import test from 'node:test'
import assert from 'node:assert/strict'
import { CONTRACT_VERSION } from '../dist/contract/index.js'
import { CreatorRegistry } from '../dist/index.js'
import { createFakeHost, manifest, sleep } from './helpers.mjs'

test('activation qualifies tool names and registers through the host; teardown removes them', async () => {
  const { host, tools } = createFakeHost()
  const registry = new CreatorRegistry({ host })

  const result = registry.register({
    manifest: manifest(),
    activate: async ctx => {
      await ctx.tools.register({ name: 'echo', description: 'Echo', execute: () => 'ok' })
      return { deactivate() {} }
    },
  })
  assert.equal(result.ok, true)
  await registry.activateAll()
  const entry = registry.get('dsh.example.alpha')
  assert.equal(entry.status, 'active')
  assert.deepEqual([...tools.keys()], ['dsh.example.alpha.echo'])
  assert.equal(tools.get('dsh.example.alpha.echo').execute(), 'ok')

  await registry.disposeAll()
  assert.equal(entry.status, 'disposed')
  assert.equal(tools.size, 0)
})

test('teardown is idempotent and runs creator deactivate handles exactly once', async () => {
  const { host, tools } = createFakeHost()
  const registry = new CreatorRegistry({ host })
  let deactivations = 0
  registry.register({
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
  await registry.activateAll()
  await registry.disposeAll()
  await registry.disposeAll()
  assert.equal(deactivations, 1)
  assert.equal(tools.size, 0)
})

test('events subscribed through ctx.on are auto-reclaimed on deactivate', async () => {
  const { host, listeners } = createFakeHost()
  const registry = new CreatorRegistry({ host })
  registry.register({
    manifest: manifest(),
    activate: ctx => {
      ctx.on('agent/pre-step', () => {})
      ctx.on('agent/pre-step', () => {})
    },
  })
  await registry.activateAll()
  assert.equal(listeners.get('agent/pre-step').length, 2)
  await registry.disposeAll()
  assert.equal(listeners.get('agent/pre-step').length, 0)
})

test('private resource keys are namespaced through the shared queue', async () => {
  const { host } = createFakeHost()
  const registry = new CreatorRegistry({ host })
  let heldCreator
  let heldKey
  registry.register({
    manifest: manifest(),
    activate: async ctx => {
      await ctx.resources.write('config', () => {
        heldCreator = registry.queue.whoHolds('dsh.example.alpha:config')
        heldKey = 'dsh.example.alpha:config'
      })
    },
  })
  await registry.activateAll()
  assert.equal(heldCreator, 'dsh.example.alpha')
  assert.equal(heldKey, 'dsh.example.alpha:config')
})

test('shared resources need manifest.shared; undeclared access rejects with SHARED_RESOURCE_NOT_ALLOWED', async () => {
  const { host } = createFakeHost()
  const registry = new CreatorRegistry({ host })
  registry.register({
    manifest: manifest({ shared: ['notes'] }),
    activate: async ctx => {
      assert.equal(await ctx.resources.write('shared:notes', () => 'ok'), 'ok')
    },
  })
  registry.register({
    manifest: manifest({ id: 'dsh.example.beta' }),
    activate: async ctx => {
      await ctx.resources.write('shared:notes', () => 'nope')
    },
  })
  await registry.activateAll()
  assert.equal(registry.get('dsh.example.alpha').status, 'active')
  const beta = registry.get('dsh.example.beta')
  assert.equal(beta.status, 'failed')
  assert.equal(beta.error.code, 'SHARED_RESOURCE_NOT_ALLOWED')
})

test('using an undeclared capability fails activation with CAPABILITY_NOT_DECLARED', async () => {
  const { host } = createFakeHost()
  const registry = new CreatorRegistry({ host })
  registry.register({
    manifest: manifest({ requires: ['resources'] }),
    activate: async ctx => {
      await ctx.tools.register({ name: 'echo' })
    },
  })
  await registry.activateAll()
  const entry = registry.get('dsh.example.alpha')
  assert.equal(entry.status, 'failed')
  assert.equal(entry.error.code, 'CAPABILITY_NOT_DECLARED')
})

test('missing required host capability blocks activation', async () => {
  const { host } = createFakeHost({ capabilities: ['resources'] })
  const registry = new CreatorRegistry({ host })
  let activated = false
  registry.register({
    manifest: manifest(),
    activate: () => {
      activated = true
    },
  })
  await registry.activateAll()
  const entry = registry.get('dsh.example.alpha')
  assert.equal(entry.status, 'failed')
  assert.equal(entry.error.code, 'CAPABILITY_UNAVAILABLE')
  assert.equal(activated, false)
})

test('a failing creator does not stop later ones and its partial registrations are cleaned up', async () => {
  const { host, tools } = createFakeHost()
  const registry = new CreatorRegistry({ host })
  registry.register({
    manifest: manifest({ id: 'dsh.example.broken', priority: 10 }),
    activate: async ctx => {
      await ctx.tools.register({ name: 'leak' })
      throw new Error('broken activation')
    },
  })
  registry.register({
    manifest: manifest({ id: 'dsh.example.healthy', priority: 20 }),
    activate: async ctx => {
      await ctx.tools.register({ name: 'ok' })
    },
  })
  await registry.activateAll()
  assert.equal(registry.get('dsh.example.broken').status, 'failed')
  assert.match(registry.get('dsh.example.broken').error.message, /broken activation/)
  assert.equal(registry.get('dsh.example.healthy').status, 'active')
  assert.deepEqual([...tools.keys()], ['dsh.example.healthy.ok'])
})

test('activation order is (priority, id); teardown order is its reverse', async () => {
  const { host } = createFakeHost()
  const registry = new CreatorRegistry({ host })
  const activated = []
  const deactivated = []
  const make = (id, priority, activateLog, deactivateLog) => ({
    manifest: manifest({ id, priority }),
    activate: () => {
      activateLog.push(id)
      return {
        deactivate() {
          deactivateLog.push(id)
        },
      }
    },
  })
  registry.register(make('dsh.example.b', 50, activated, deactivated))
  registry.register(make('dsh.example.a', 50, activated, deactivated))
  registry.register(make('dsh.example.c', 10, activated, deactivated))

  await registry.activateAll()
  assert.deepEqual(activated, ['dsh.example.c', 'dsh.example.a', 'dsh.example.b'])
  await registry.disposeAll()
  assert.deepEqual(deactivated, ['dsh.example.b', 'dsh.example.a', 'dsh.example.c'])
})

test('manifest validation and duplicate ids are refused at register time', () => {
  const { host } = createFakeHost()
  const registry = new CreatorRegistry({ host })
  const invalid = registry.register({ manifest: manifest({ id: 'bad' }), activate: () => {} })
  assert.equal(invalid.ok, false)
  assert.match(invalid.errors.join('\n'), /id must be lowercase namespaced/)
  assert.equal(registry.list().length, 0)

  const first = registry.register({ manifest: manifest(), activate: () => {} })
  const duplicate = registry.register({ manifest: manifest(), activate: () => {} })
  assert.equal(first.ok, true)
  assert.equal(duplicate.ok, false)
  assert.match(duplicate.errors.join('\n'), /already registered/)
  assert.equal(registry.list().length, 1)
})

test('config is validated through manifest.configSchema and passed to the creator', async () => {
  const { host } = createFakeHost({ configs: { 'dsh.example.alpha': { count: '7' } } })
  const registry = new CreatorRegistry({ host })
  let received
  registry.register({
    manifest: manifest({ configSchema: raw => ({ count: Number(raw.count), normalised: true }) }),
    activate: (ctx, config) => {
      received = { argument: config, context: ctx.config }
    },
  })
  await registry.activateAll()
  assert.deepEqual(received.argument, { count: 7, normalised: true })
  assert.deepEqual(received.context, { count: 7, normalised: true })
  assert.equal(registry.get('dsh.example.alpha').status, 'active')
})

test('a config schema that throws marks the creator failed after teardown-safe handling', async () => {
  const { host, logs } = createFakeHost()
  const registry = new CreatorRegistry({ host })
  registry.register({
    manifest: manifest({ configSchema: () => { throw new Error('bad config') } }),
    activate: () => {},
  })
  await registry.activateAll()
  const entry = registry.get('dsh.example.alpha')
  assert.equal(entry.status, 'failed')
  assert.match(entry.error.message, /bad config/)
  assert.equal(logs.length, 0)
})

test('getService works only when declared and reaches the host service map', async () => {
  const { host } = createFakeHost({ services: { sessionLog: { write: () => 'ok' } } })
  const registry = new CreatorRegistry({ host })
  let service
  registry.register({
    manifest: manifest({ optional: ['services'] }),
    activate: ctx => {
      service = ctx.getService('sessionLog')
    },
  })
  registry.register({
    manifest: manifest({ id: 'dsh.example.beta' }),
    activate: ctx => {
      ctx.getService('sessionLog')
    },
  })
  await registry.activateAll()
  assert.equal(service.write(), 'ok')
  assert.equal(registry.get('dsh.example.beta').status, 'failed')
  assert.equal(registry.get('dsh.example.beta').error.code, 'CAPABILITY_NOT_DECLARED')
})

test('tool unregister through the context removes only that tool', async () => {
  const { host, tools } = createFakeHost()
  const registry = new CreatorRegistry({ host })
  let unregisterError
  registry.register({
    manifest: manifest(),
    activate: async ctx => {
      await ctx.tools.register({ name: 'one' })
      await ctx.tools.register({ name: 'two' })
      await ctx.tools.unregister('one')
      try {
        await ctx.tools.unregister('missing')
      } catch (error) {
        unregisterError = error
      }
    },
  })
  await registry.activateAll()
  assert.deepEqual([...tools.keys()], ['dsh.example.alpha.two'])
  assert.equal(unregisterError.code, 'TOOL_NOT_REGISTERED')
  await registry.disposeAll()
  assert.equal(tools.size, 0)
})

test('failed deactivate still lets the rest of teardown finish and is logged', async () => {
  const { host, tools, logs } = createFakeHost()
  const registry = new CreatorRegistry({ host })
  registry.register({
    manifest: manifest(),
    activate: async ctx => {
      await ctx.tools.register({ name: 'echo' })
      return {
        deactivate() {
          throw new Error('cleanup boom')
        },
      }
    },
  })
  await registry.activateAll()
  await registry.disposeAll()
  const entry = registry.get('dsh.example.alpha')
  assert.equal(entry.status, 'disposed')
  assert.equal(tools.size, 0)
  assert.equal(logs.length, 1)
  assert.match(logs[0].message, /deactivate threw/)
})

test('two creators writing the same shared key are serialized by the queue', async () => {
  const { host } = createFakeHost()
  const registry = new CreatorRegistry({ host })
  const events = []
  let alphaCtx
  let betaCtx

  registry.register({
    manifest: manifest({ id: 'dsh.example.alpha', shared: ['notes'] }),
    activate: ctx => {
      alphaCtx = ctx
    },
  })
  registry.register({
    manifest: manifest({ id: 'dsh.example.beta', shared: ['notes'] }),
    activate: ctx => {
      betaCtx = ctx
    },
  })

  await registry.activateAll()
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

test('a descriptor host routes that Creator tools, events and logs; others stay on the registry host', async () => {
  const registrySide = createFakeHost()
  const creatorSide = createFakeHost()
  const registry = new CreatorRegistry({ host: registrySide.host })

  registry.register({
    manifest: manifest({ id: 'dsh.example.alpha' }),
    host: creatorSide.host,
    activate: async ctx => {
      await ctx.tools.register({ name: 'echo' })
      ctx.on('agent/pre-step', () => {})
      ctx.log('info', 'from alpha')
    },
  })
  registry.register({
    manifest: manifest({ id: 'dsh.example.beta' }),
    activate: async ctx => {
      await ctx.tools.register({ name: 'echo' })
      ctx.log('info', 'from beta')
    },
  })
  await registry.activateAll()

  assert.deepEqual([...creatorSide.tools.keys()], ['dsh.example.alpha.echo'])
  assert.deepEqual([...registrySide.tools.keys()], ['dsh.example.beta.echo'])
  assert.equal(creatorSide.listeners.get('agent/pre-step').length, 1)
  assert.equal(registrySide.listeners.get('agent/pre-step'), undefined)
  assert.match(creatorSide.logs.map(l => l.creatorId).join(','), /^dsh\.example\.alpha$/)
  assert.match(registrySide.logs.map(l => l.creatorId).join(','), /^dsh\.example\.beta$/)

  await registry.disposeAll()
  assert.equal(creatorSide.tools.size, 0)
  assert.equal(registrySide.tools.size, 0)
  assert.equal(creatorSide.listeners.get('agent/pre-step').length, 0)
})

test('capabilities for a Creator come from its own host, not the registry host', async () => {
  const registrySide = createFakeHost()
  const creatorSide = createFakeHost({
    capabilities: ['tools', 'resources', 'config'], // no events
  })
  const registry = new CreatorRegistry({ host: registrySide.host })

  registry.register({
    manifest: manifest({ id: 'dsh.example.alpha' }),
    host: creatorSide.host,
    activate: async () => {
      throw new Error('must not activate')
    },
  })
  registry.register({
    manifest: manifest({ id: 'dsh.example.beta' }),
    activate: () => {},
  })
  await registry.activateAll()

  const alpha = registry.get('dsh.example.alpha')
  assert.equal(alpha.status, 'failed')
  assert.equal(alpha.error.code, 'CAPABILITY_UNAVAILABLE')
  assert.match(alpha.error.message, /events/)
  assert.equal(registry.get('dsh.example.beta').status, 'active')
})

test('unregister deactivates an active Creator, removes it, and frees its id for re-registration', async () => {
  const { host, tools } = createFakeHost()
  const registry = new CreatorRegistry({ host })
  let deactivations = 0
  const activate = async ctx => {
    await ctx.tools.register({ name: 'echo' })
    return {
      deactivate() {
        deactivations += 1
      },
    }
  }
  registry.register({ manifest: manifest(), activate })
  await registry.activateAll()
  assert.equal(registry.get('dsh.example.alpha').status, 'active')

  await registry.unregister('dsh.example.alpha')
  assert.equal(deactivations, 1)
  assert.equal(tools.size, 0)
  assert.equal(registry.get('dsh.example.alpha'), undefined)
  assert.equal(registry.list().length, 0)

  // the id is free again
  assert.equal(registry.register({ manifest: manifest(), activate }).ok, true)
  await registry.activateAll()
  assert.equal(registry.get('dsh.example.alpha').status, 'active')
  await registry.disposeAll()
})

test('unregister is a no-op for an unknown id and teardown still runs once', async () => {
  const { host, tools } = createFakeHost()
  const registry = new CreatorRegistry({ host })
  await registry.unregister('dsh.example.unknown')

  let deactivations = 0
  registry.register({
    manifest: manifest(),
    activate: async ctx => {
      await ctx.tools.register({ name: 'echo' })
      return { deactivate: () => { deactivations += 1 } }
    },
  })
  await registry.activateAll()
  await registry.unregister('dsh.example.alpha')
  await registry.unregister('dsh.example.alpha')
  await registry.disposeAll()
  assert.equal(deactivations, 1)
  assert.equal(tools.size, 0)
})

test('unregister while activating tears the Creator down once activation settles', async () => {
  const { host, tools } = createFakeHost()
  const registry = new CreatorRegistry({ host })
  let release
  const gate = new Promise(resolve => {
    release = resolve
  })
  let deactivations = 0

  registry.register({
    manifest: manifest(),
    activate: async ctx => {
      await gate
      await ctx.tools.register({ name: 'echo' })
      return { deactivate: () => { deactivations += 1 } }
    },
  })
  const activation = registry.activateAll()
  await sleep(2)
  assert.equal(registry.get('dsh.example.alpha').status, 'activating')

  await registry.unregister('dsh.example.alpha')
  assert.equal(registry.get('dsh.example.alpha'), undefined)
  release()
  await activation

  assert.equal(deactivations, 1)
  assert.equal(tools.size, 0)
  assert.equal(registry.list().length, 0)
})

test('disposeAll during an activation tears that Creator down once activation settles', async () => {
  const { host, tools } = createFakeHost()
  const registry = new CreatorRegistry({ host })
  let release
  const gate = new Promise(resolve => {
    release = resolve
  })
  let deactivations = 0

  registry.register({
    manifest: manifest(),
    activate: async ctx => {
      await gate
      await ctx.tools.register({ name: 'echo' })
      return { deactivate: () => { deactivations += 1 } }
    },
  })
  const activation = registry.activateAll()
  await sleep(2)
  assert.equal(registry.get('dsh.example.alpha').status, 'activating')

  const disposing = registry.disposeAll()
  release()
  await Promise.all([activation, disposing])

  assert.equal(deactivations, 1)
  assert.equal(tools.size, 0)
  assert.equal(registry.get('dsh.example.alpha').status, 'disposed')
})
