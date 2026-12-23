import test from 'node:test'
import assert from 'node:assert/strict'
import { createLocalHostServices, defineCreatorPlugin } from '../dist/index.js'
import { manifest } from './helpers.mjs'

function createFakeTools() {
  const tools = new Map()
  return {
    tools,
    service: {
      register(definition) {
        if (tools.has(definition.name)) throw new Error(`duplicate tool ${definition.name}`)
        tools.set(definition.name, definition)
        return () => {
          tools.delete(definition.name)
        }
      },
    },
  }
}

function createFakeCtx(options = {}) {
  const services = new Map(Object.entries(options.services ?? {}))
  if (options.tools !== undefined) services.set('tools', options.tools)
  const listeners = new Map()
  const effects = []
  const logs = { info: [], warn: [], error: [] }
  const logger = {
    info: (...args) => logs.info.push(args),
    warn: (...args) => logs.warn.push(args),
    error: (...args) => logs.error.push(args),
  }
  const on = options.events === false
    ? undefined
    : (event, handler) => {
      const list = listeners.get(event) ?? []
      list.push(handler)
      listeners.set(event, list)
      return () => {
        const current = listeners.get(event) ?? []
        const index = current.indexOf(handler)
        if (index >= 0) current.splice(index, 1)
      }
    }
  const ctx = {
    get(name) {
      return services.get(name)
    },
    ...(on === undefined ? {} : { on }),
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
  return { ctx, services, listeners, logs, effects, unload }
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

test('hosted mode: with a dsh-factory service the helper registers instead of running the creator', async () => {
  const factory = createFakeFactory()
  const { ctx, unload } = createFakeCtx({ services: { 'dsh-factory': factory.service } })
  let activatedLocally = 0
  const activate = () => {
    activatedLocally += 1
  }
  const creatorManifest = manifest()
  const mod = defineCreatorPlugin(creatorManifest, activate)

  assert.equal(mod.name, 'dsh.example.alpha')
  assert.deepEqual(mod.inject, ['tools'], 'Cordis waits for a service the manifest requires')
  // Cordis reads a Standard Schema from `Config`; our core owns validation.
  assert.equal(typeof mod.Config['~standard'].validate, 'function')
  assert.deepEqual(mod.Config['~standard'].validate({ answer: 42 }), { value: { answer: 42 } })
  await mod.apply(ctx, { answer: 42 })

  assert.equal(activatedLocally, 0, 'the factory owns activation in hosted mode')
  assert.equal(factory.registrations.length, 1)
  assert.equal(factory.registrations[0].manifest.id, 'dsh.example.alpha')
  assert.equal(factory.registrations[0].activate, activate)
  assert.deepEqual(factory.registrations[0].config, { answer: 42 })

  await unload()
  assert.deepEqual(factory.disposed, ['dsh.example.alpha'])
})

test('fallback mode: without a factory the helper runs the creator on a local runtime and cleans up on unload', async () => {
  const fakeTools = createFakeTools()
  const { ctx, listeners, logs, unload } = createFakeCtx({ tools: fakeTools.service })
  let seenCreatorId
  let seenConfig

  const mod = defineCreatorPlugin(manifest(), async (creatorCtx, config) => {
    seenCreatorId = creatorCtx.creatorId
    seenConfig = config
    await creatorCtx.tools.register({ name: 'echo', execute: () => 'hi' })
    creatorCtx.on('agent/pre-step', () => {})
    creatorCtx.log('info', 'hello from creator')
    return {
      deactivate() {
        creatorCtx.log('info', 'deactivate called')
      },
    }
  })

  await mod.apply(ctx, { value: 1 })

  assert.equal(seenCreatorId, 'dsh.example.alpha')
  assert.deepEqual(seenConfig, { value: 1 })
  assert.ok(fakeTools.tools.has('dsh.example.alpha.echo'))
  assert.equal(listeners.get('agent/pre-step').length, 1)
  assert.match(logs.info.map(args => args[0]).join('\n'), /\[dsh\.example\.alpha\] hello from creator/)

  await unload()
  assert.equal(fakeTools.tools.size, 0)
  assert.equal(listeners.get('agent/pre-step').length, 0)
  assert.match(logs.info.map(args => args[0]).join('\n'), /deactivate called/)
})

test('fallback mode: a missing required capability marks the creator failed and logs the reason', async () => {
  const { ctx, logs, unload } = createFakeCtx({ events: false })
  const requiredTools = manifest({ requires: ['tools', 'resources', 'events', 'config'] })
  let activated = false
  const mod = defineCreatorPlugin(requiredTools, () => {
    activated = true
  })
  await mod.apply(ctx, {})
  assert.equal(activated, false)
  assert.match(logs.error.map(args => args[0]).join('\n'), /failed to activate in fallback mode/)
  assert.match(logs.error.map(args => args[0]).join('\n'), /requires unavailable capabilities: tools, events/)
  await unload()
})

test('fallback can be disabled: without a factory the plugin skips and warns', async () => {
  const fakeTools = createFakeTools()
  const { ctx, logs, effects } = createFakeCtx({ tools: fakeTools.service })
  const mod = defineCreatorPlugin(
    manifest(),
    async creatorCtx => {
      await creatorCtx.tools.register({ name: 'echo' })
    },
    { fallback: false },
  )
  await mod.apply(ctx, {})
  assert.equal(fakeTools.tools.size, 0)
  assert.equal(effects.length, 0)
  assert.match(logs.warn.map(args => args[0]).join('\n'), /fallback is disabled/)
})

test('fallback mode: resources go through a local queue and the namespace is the creator id', async () => {
  const fakeTools = createFakeTools()
  const { ctx, unload } = createFakeCtx({ tools: fakeTools.service })
  let held
  const mod = defineCreatorPlugin(manifest(), async creatorCtx => {
    await creatorCtx.resources.write('config', () => {
      held = creatorCtx.creatorId
    })
  })
  await mod.apply(ctx, {})
  assert.equal(held, 'dsh.example.alpha')
  await unload()
})

test('a manifest that does not require tools declares no Cordis service dependency', () => {
  const mod = defineCreatorPlugin(manifest({ requires: ['resources', 'config'] }), () => {})
  assert.equal(mod.inject, undefined)
})

test('host capabilities sample services at call time instead of freezing apply-time availability', () => {
  const services = new Map()
  const ctx = {
    get: name => services.get(name),
    logger: { info() {}, warn() {}, error() {} },
  }
  const host = createLocalHostServices(ctx, manifest(), {})
  assert.equal(host.capabilities.has('tools'), false)
  assert.equal(host.capabilities.has('events'), false)
  assert.equal(host.capabilities.has('resources'), true)

  services.set('tools', { register: () => () => {} })
  assert.equal(host.capabilities.has('tools'), true)
  assert.ok([...host.capabilities].includes('tools'))
  // The adapter resolves the tools service when register is called, not when built.
  assert.equal(typeof host.tools.register({ name: 'echo' }), 'function')
})
