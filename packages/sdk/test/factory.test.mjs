import test from 'node:test'
import assert from 'node:assert/strict'
import { CONTRACT_VERSION } from '../dist/contract/index.js'
import { createFactoryService } from '../dist/index.js'
import { createFakeHost, manifest, sleep } from './helpers.mjs'

/** A Cordis-like context for the factory host. */
function createHostCtx() {
  const tools = new Map()
  const listeners = new Map()
  const logs = { info: [], warn: [], error: [] }
  const effects = []
  const services = new Map()
  services.set('tools', {
    register(definition) {
      if (tools.has(definition.name)) throw new Error(`duplicate tool ${definition.name}`)
      tools.set(definition.name, definition)
      return () => {
        if (tools.get(definition.name) === definition) tools.delete(definition.name)
      }
    },
  })
  const logger = {
    info: (...args) => logs.info.push(args),
    warn: (...args) => logs.warn.push(args),
    error: (...args) => logs.error.push(args),
  }
  const ctx = {
    get: name => services.get(name),
    on(event, handler) {
      const list = listeners.get(event) ?? []
      list.push(handler)
      listeners.set(event, list)
      return () => {
        const current = listeners.get(event) ?? []
        const index = current.indexOf(handler)
        if (index >= 0) current.splice(index, 1)
      }
    },
    effect(callback) {
      const dispose = callback()
      effects.push(dispose)
      return dispose
    },
    logger,
  }
  async function unload() {
    for (const dispose of effects.splice(0).reverse()) await dispose?.()
  }
  return { ctx, tools, listeners, logs, effects, services, logger, unload }
}

test('createFactoryService exposes the contract version, activates on the shared queue and disposes with its host', async () => {
  const host = createHostCtx()
  const factory = createFactoryService(host.ctx)
  assert.equal(factory.contractVersion, CONTRACT_VERSION)
  assert.deepEqual(factory.list(), [])

  let active = 0
  const dispose = factory.register({
    manifest: manifest(),
    activate: async ctx => {
      active += 1
      await ctx.tools.register({ name: 'echo', description: 'echo' })
      return {
        deactivate() {
          active -= 1
        },
      }
    },
  })

  await factory.whenIdle()
  assert.equal(active, 1)
  assert.deepEqual(factory.list().map(s => [s.id, s.status]), [['dsh.example.alpha', 'active']])
  assert.deepEqual([...host.tools.keys()], ['dsh.example.alpha.echo'])

  await dispose()
  assert.equal(active, 0)
  assert.equal(host.tools.size, 0)
  assert.deepEqual(factory.list(), [])

  // The id is free again after the disposer ran.
  factory.register({ manifest: manifest(), activate: ctx => { void ctx } })
  await factory.whenIdle()
  assert.equal(factory.list()[0].status, 'active')

  // Unloading the factory host deactivates what is still registered.
  await host.unload()
  assert.equal(factory.list()[0].status, 'disposed')
})

test('a registration host keeps the Creator transport in its own scope while config and queue stay with the factory', async () => {
  const host = createHostCtx()
  const creatorSide = createFakeHost()
  const factory = createFactoryService(host.ctx)

  let seenConfig
  factory.register({
    manifest: manifest(),
    config: { answer: 42 },
    host: creatorSide.host,
    activate: async (ctx, config) => {
      seenConfig = config
      await ctx.tools.register({ name: 'echo' })
      ctx.on('agent/pre-step', () => {})
      ctx.log('info', 'from creator')
    },
  })
  await factory.whenIdle()

  assert.deepEqual(seenConfig, { answer: 42 })
  assert.deepEqual([...creatorSide.tools.keys()], ['dsh.example.alpha.echo'])
  assert.equal(host.tools.size, 0, 'the factory ctx tool registry is not touched')
  assert.equal(creatorSide.listeners.get('agent/pre-step').length, 1)
  assert.equal(host.listeners.get('agent/pre-step'), undefined)
  assert.match(creatorSide.logs[0].message, /from creator/)

  await factory.disposeAll()
  assert.equal(creatorSide.tools.size, 0)
  assert.equal(creatorSide.listeners.get('agent/pre-step').length, 0)
})

test('two creators registered with the factory share its queue for the same shared key', async () => {
  const host = createHostCtx()
  const factory = createFactoryService(host.ctx)
  const events = []
  let alphaCtx
  let betaCtx

  factory.register({
    manifest: manifest({ id: 'dsh.example.alpha', shared: ['notes'] }),
    host: createFakeHost().host,
    activate: ctx => {
      alphaCtx = ctx
    },
  })
  factory.register({
    manifest: manifest({ id: 'dsh.example.beta', shared: ['notes'] }),
    host: createFakeHost().host,
    activate: ctx => {
      betaCtx = ctx
    },
  })
  await factory.whenIdle()

  const first = alphaCtx.resources.write('shared:notes', async () => {
    events.push('alpha:start')
    await sleep(20)
    events.push('alpha:end')
  })
  await sleep(2)
  const second = betaCtx.resources.write('shared:notes', () => {
    events.push('beta:start')
  })
  await Promise.all([first, second])
  assert.deepEqual(events, ['alpha:start', 'alpha:end', 'beta:start'])
})

test('a duplicate id is rejected without disturbing the first registration', async () => {
  const host = createHostCtx()
  const factory = createFactoryService(host.ctx)
  let first = 0
  let second = 0
  factory.register({
    manifest: manifest(),
    activate: () => {
      first += 1
    },
  })
  const disposeSecond = factory.register({
    manifest: manifest(),
    activate: () => {
      second += 1
    },
  })
  await factory.whenIdle()
  await disposeSecond()

  assert.equal(first, 1)
  assert.equal(second, 0)
  assert.equal(factory.list()[0].status, 'active')
  assert.match(host.logs.error.map(args => args[0]).join('\n'), /already registered/)
})

test('an invalid manifest is refused with a logged reason', async () => {
  const host = createHostCtx()
  const factory = createFactoryService(host.ctx)
  const dispose = factory.register({
    manifest: { id: 'Bad Id' },
    activate: () => {},
  })
  await factory.whenIdle()
  await dispose()
  assert.deepEqual(factory.list(), [])
  assert.match(host.logs.error.map(args => args[0]).join('\n'), /registration rejected/)
  assert.match(host.logs.error.map(args => args[0]).join('\n'), /id must be lowercase namespaced form/)
})

test('a failed activation is logged once and later creations still activate', async () => {
  const host = createHostCtx()
  const factory = createFactoryService(host.ctx)
  factory.register({
    manifest: manifest({ id: 'dsh.example.alpha' }),
    activate: () => {
      throw new Error('boom')
    },
  })
  factory.register({
    manifest: manifest({ id: 'dsh.example.beta' }),
    activate: () => {},
  })
  await factory.whenIdle()

  const statuses = Object.fromEntries(factory.list().map(s => [s.id, s]))
  assert.equal(statuses['dsh.example.alpha'].status, 'failed')
  assert.match(statuses['dsh.example.alpha'].error, /boom/)
  assert.equal(statuses['dsh.example.beta'].status, 'active')
  const failures = host.logs.error.filter(args => /activation failed/.test(args[0]))
  assert.equal(failures.length, 1)
  assert.match(failures[0][0], /dsh\.example\.alpha/)
})
