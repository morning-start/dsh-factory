import test from 'node:test'
import assert from 'node:assert/strict'
import { CONTRACT_VERSION } from '../dist/contract/index.js'
import { checkCreatorConformance } from '../dist/testing.js'

function manifest(overrides = {}) {
  return {
    id: 'dsh.example.demo',
    version: '0.1.0',
    displayName: 'Demo',
    requires: ['tools', 'config'],
    configSchema: value => value ?? {},
    contractVersion: CONTRACT_VERSION,
    ...overrides,
  }
}

test('checkCreatorConformance passes a Creator that activates, registers and deactivates idempotently', async () => {
  let deactivations = 0
  const result = await checkCreatorConformance({
    manifest: manifest(),
    activate: async ctx => {
      await ctx.tools.register({ name: 'echo' })
      return {
        deactivate() {
          deactivations += 1
        },
      }
    },
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.problems, [])
  assert.deepEqual(result.tools, ['dsh.example.demo.echo'])
  assert.equal(deactivations, 2)
})

test('checkCreatorConformance reports a invalid manifest without calling activate', async () => {
  let called = false
  const result = await checkCreatorConformance({
    manifest: manifest({ contractVersion: '9.9' }),
    activate: () => {
      called = true
    },
  })
  assert.equal(result.ok, false)
  assert.ok(result.problems.some(problem => problem.includes('contractVersion')))
  assert.equal(called, false)
})

test('checkCreatorConformance reports activation errors and non-idempotent deactivate', async () => {
  const throws = await checkCreatorConformance({
    manifest: manifest(),
    activate: () => {
      throw new Error('boom')
    },
  })
  assert.equal(throws.ok, false)
  assert.deepEqual(throws.problems, ['activate threw: boom'])

  let calls = 0
  const once = await checkCreatorConformance({
    manifest: manifest(),
    activate: () => ({
      deactivate() {
        calls += 1
        if (calls > 1) throw new Error('already disposed')
      },
    }),
  })
  assert.equal(once.ok, false)
  assert.ok(once.problems.some(problem => problem.startsWith('deactivate #2 threw')))
})

test('checkCreatorConformance flags a handle without deactivate', async () => {
  const result = await checkCreatorConformance({
    manifest: manifest(),
    activate: async () => ({ health: () => ({ ok: true }) }),
  })
  assert.equal(result.ok, false)
  assert.ok(result.problems.some(problem => problem.includes('without a deactivate() function')))
})
