import test from 'node:test'
import assert from 'node:assert/strict'
import { CONTRACT_VERSION } from '../dist/contract/index.js'
import { createMockContext, validateManifest } from '../dist/testing.js'

function manifest(overrides = {}) {
  return {
    id: 'dsh.example.demo',
    version: '0.1.0',
    displayName: 'Demo',
    requires: ['tools', 'resources', 'events', 'config'],
    optional: ['services'],
    shared: ['notes'],
    configSchema: value => value ?? {},
    contractVersion: CONTRACT_VERSION,
    ...overrides,
  }
}

test('mock context prefixes tools with the creator id and supports unregister', async () => {
  const ctx = createMockContext(manifest())
  await ctx.tools.register({ name: 'echo', description: 'Echo', execute: () => 'ok' })
  assert.deepEqual([...ctx.mock.tools.keys()], ['dsh.example.demo.echo'])
  assert.equal(ctx.mock.tools.get('dsh.example.demo.echo').execute(), 'ok')
  await assert.rejects(ctx.tools.register({ name: 'echo' }), /already registered/)
  await ctx.tools.unregister('echo')
  assert.equal(ctx.mock.tools.size, 0)
  await assert.rejects(ctx.tools.unregister('echo'), /not registered/)
})

test('mock context rejects pre-qualified tool names', async () => {
  const ctx = createMockContext(manifest())
  await assert.rejects(ctx.tools.register({ name: 'dsh.example.demo.echo' }), /bare name/)
  await assert.rejects(ctx.tools.register({ name: '' }), /bare name/)
})

test('mock context checks capability declarations', async () => {
  const withoutTools = createMockContext(manifest({ requires: ['resources'], optional: [] }))
  await assert.rejects(withoutTools.tools.register({ name: 'echo' }), /without declaring it/)
  assert.throws(() => withoutTools.on('x', () => {}), /without declaring it/)
  assert.throws(() => withoutTools.getService('anything'), /without declaring it/)
})

test('mock context runs resource callbacks and enforces shared declarations', async () => {
  const ctx = createMockContext(manifest())
  assert.equal(await ctx.resources.write('config', async () => 42), 42)
  assert.equal(await ctx.resources.read('shared:notes', () => 'ok'), 'ok')
  await assert.rejects(
    ctx.resources.read('shared:other', () => 'no'),
    /may not access shared resource/,
  )
})

test('mock context records events, logs, config; config is frozen', () => {
  const ctx = createMockContext(manifest(), { config: { answer: 42 } })
  const handler = () => {}
  ctx.on('agent/pre-step', handler)
  ctx.log('warn', 'careful', { n: 1 })
  assert.equal(ctx.mock.events.length, 1)
  assert.equal(ctx.mock.events[0].event, 'agent/pre-step')
  assert.equal(ctx.mock.events[0].handler, handler)
  assert.deepEqual(ctx.mock.logs, [{ level: 'warn', message: 'careful', details: [{ n: 1 }] }])
  assert.deepEqual({ ...ctx.config }, { answer: 42 })
  assert.equal(Object.isFrozen(ctx.config), true)
})

test('createMockContext refuses an invalid manifest; testing re-exports validateManifest', () => {
  assert.throws(() => createMockContext(manifest({ id: 'bad' })), /invalid manifest/)
  assert.equal(typeof validateManifest, 'function')
  assert.equal(validateManifest(manifest()).ok, true)
})
