import test from 'node:test'
import assert from 'node:assert/strict'
import { defineCreatorPlugin } from '../dist/index.js'
import { manifest } from './helpers.mjs'

/** Minimal Cordis-like context: get/on/effect/logger/fiber + inject watchers. */
function createReactiveCtx() {
  const tools = new Map()
  const services = new Map()
  const logs = { info: [], warn: [], error: [] }
  const rootEffects = []
  const watchers = []
  const logger = {
    info: (...args) => logs.info.push(args),
    warn: (...args) => logs.warn.push(args),
    error: (...args) => logs.error.push(args),
  }
  const toolsService = {
    register(definition) {
      if (tools.has(definition.name)) throw new Error(`duplicate tool ${definition.name}`)
      tools.set(definition.name, definition)
      return () => {
        if (tools.get(definition.name) === definition) tools.delete(definition.name)
      }
    },
  }
  services.set('tools', toolsService)

  let settleChain = Promise.resolve()
  let unloaded = false
  function settle() {
    // Serialize concurrent settles so watcher state advances one step at a time.
    const run = settleChain.then(async () => {
      if (unloaded) return
      for (let round = 0; round < 8; round += 1) {
        let changed = false
        for (const watcher of watchers) {
          const available = watcher.deps.every(dep => services.get(dep) !== undefined)
          if (available && !watcher.running) {
            changed = true
            watcher.running = true
            const cleanups = []
            watcher.cleanups = cleanups
            const fctx = {
              get: name => services.get(name),
              on: ctx.on,
              effect(callback) {
                const dispose = callback()
                cleanups.push(dispose)
                return dispose
              },
              logger,
              fiber: { state: 2 },
            }
            await watcher.callback(fctx)
          } else if (!available && watcher.running) {
            changed = true
            await stopWatcher(watcher)
          }
        }
        await new Promise(resolve => setTimeout(resolve, 0))
        if (!changed && round >= 2) break
      }
    })
    settleChain = run.then(() => {}, () => {})
    return run
  }

  async function stopWatcher(watcher) {
    watcher.running = false
    const cleanups = watcher.cleanups.splice(0)
    for (const dispose of cleanups.reverse()) await dispose?.()
  }

  const ctx = {
    get: name => services.get(name),
    on() {
      return () => {}
    },
    effect(callback) {
      const dispose = callback()
      rootEffects.push(dispose)
      return dispose
    },
    logger,
    fiber: { state: 2 },
    inject(deps, callback) {
      const watcher = { deps: [...deps], callback, running: false, cleanups: [] }
      watchers.push(watcher)
      return {
        then(onFulfilled, onRejected) {
          return settle().then(onFulfilled, onRejected)
        },
      }
    },
  }

  async function unload() {
    ctx.fiber.state = 5
    for (const watcher of watchers) if (watcher.running) await stopWatcher(watcher)
    for (const dispose of rootEffects.splice(0).reverse()) await dispose?.()
    unloaded = true
    ctx.fiber.state = 4
    await settle()
  }

  return {
    ctx,
    tools,
    toolsService,
    logs,
    services,
    watchers,
    settle,
    unload,
    install: (name, value) => services.set(name, value),
    remove: name => services.delete(name),
  }
}

function createFakeFactory() {
  const registrations = []
  const disposed = []
  return {
    registrations,
    disposed,
    service: {
      contractVersion: '1.0',
      register(registration) {
        registrations.push(registration)
        return () => {
          disposed.push(registration.manifest.id)
        }
      },
    },
  }
}

test('reactive: a factory arriving later takes over from the local runtime, and leaving hands it back', async () => {
  const h = createReactiveCtx()
  let active = 0
  const mod = defineCreatorPlugin(manifest(), async ctx => {
    active += 1
    await ctx.tools.register({ name: 'echo' })
    return { deactivate: () => { active -= 1 } }
  })

  await mod.apply(h.ctx, { a: 1 })
  assert.equal(active, 1, 'no factory yet: local runtime is active')
  assert.ok(h.tools.has('dsh.example.alpha.echo'))
  assert.equal(h.watchers.length, 1)

  const factory = createFakeFactory()
  h.install('dsh-factory', factory.service)
  await h.settle()
  assert.equal(active, 0, 'local runtime was stopped before registering')
  assert.equal(factory.registrations.length, 1)
  assert.equal(factory.registrations[0].manifest.id, 'dsh.example.alpha')
  assert.ok(factory.registrations[0].host, 'the Creator transport travels with the registration')
  assert.equal(factory.registrations[0].host.tools !== undefined, true)
  assert.equal(h.tools.size, 0)

  h.remove('dsh-factory')
  await h.settle()
  assert.deepEqual(factory.disposed, ['dsh.example.alpha'])
  assert.equal(active, 1, 'factory gone: local runtime resumed')
  assert.ok(h.tools.has('dsh.example.alpha.echo'))

  await h.unload()
  assert.equal(active, 0)
  assert.equal(h.tools.size, 0)
})

test('reactive: with the factory already installed the Creator registers without ever activating locally', async () => {
  const h = createReactiveCtx()
  const factory = createFakeFactory()
  h.install('dsh-factory', factory.service)
  let active = 0
  const mod = defineCreatorPlugin(manifest(), () => {
    active += 1
  })

  await mod.apply(h.ctx, { answer: 42 })
  await h.settle()
  assert.equal(active, 0)
  assert.equal(factory.registrations.length, 1)
  assert.deepEqual(factory.registrations[0].config, { answer: 42 })
  await h.unload()
})

test('reactive: fallback disabled waits for a factory and still registers when it arrives', async () => {
  const h = createReactiveCtx()
  let active = 0
  const mod = defineCreatorPlugin(
    manifest(),
    () => {
      active += 1
    },
    { fallback: false },
  )
  await mod.apply(h.ctx, {})
  await h.settle()
  assert.equal(active, 0)
  assert.match(h.logs.warn.map(args => args[0]).join('\n'), /fallback is disabled/)

  const factory = createFakeFactory()
  h.install('dsh-factory', factory.service)
  await h.settle()
  assert.equal(factory.registrations.length, 1)
  assert.equal(active, 0)
  await h.unload()
})

test('reactive: unloading the Creator while hosted does not restart a local runtime', async () => {
  const h = createReactiveCtx()
  const factory = createFakeFactory()
  h.install('dsh-factory', factory.service)
  let active = 0
  const mod = defineCreatorPlugin(manifest(), () => {
    active += 1
  })
  await mod.apply(h.ctx, {})
  await h.settle()
  assert.equal(factory.registrations.length, 1)

  await h.unload()
  assert.deepEqual(factory.disposed, ['dsh.example.alpha'])
  assert.equal(active, 0, 'no local activation during the unload')
  assert.equal(h.tools.size, 0)
})

test('reactive: a throwing registration falls back locally when fallback is enabled', async () => {
  const h = createReactiveCtx()
  h.install('dsh-factory', {
    contractVersion: '1.0',
    register() {
      throw new Error('factory exploded')
    },
  })
  let active = 0
  const mod = defineCreatorPlugin(manifest(), async ctx => {
    active += 1
    await ctx.tools.register({ name: 'echo' })
    return { deactivate: () => { active -= 1 } }
  })
  await mod.apply(h.ctx, {})
  await h.settle()
  assert.equal(active, 1)
  assert.ok(h.tools.has('dsh.example.alpha.echo'))
  assert.match(h.logs.error.map(args => args[0]).join('\n'), /factory exploded/)
  await h.unload()
  assert.equal(active, 0)
})

test('reactive: a tools service that appears after apply defers the whole Creator start', async () => {
  const h = createReactiveCtx()
  h.remove('tools')
  let active = 0
  const mod = defineCreatorPlugin(manifest(), async ctx => {
    active += 1
    await ctx.tools.register({ name: 'echo' })
    return { deactivate: () => { active -= 1 } }
  })

  await mod.apply(h.ctx, {})
  await h.settle()
  assert.equal(active, 0, 'nothing may activate while the required tools service is missing')
  assert.equal(h.watchers.length, 1)
  assert.deepEqual(h.watchers[0].deps, ['tools'])

  h.install('tools', h.toolsService)
  await h.settle()
  assert.equal(active, 1)
  assert.ok(h.tools.has('dsh.example.alpha.echo'))

  await h.unload()
  assert.equal(active, 0)
  assert.equal(h.tools.size, 0)
})
