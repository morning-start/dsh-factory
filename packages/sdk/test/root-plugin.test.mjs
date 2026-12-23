import test from 'node:test'
import assert from 'node:assert/strict'
import { manifest } from './helpers.mjs'

const rootModule = await import(new URL('../../../index.js', import.meta.url).href)

function createRootCtx() {
  const tools = new Map()
  const provided = new Map()
  const effects = []
  const logs = []
  const logger = {
    info: (...args) => logs.push(['info', ...args]),
    warn: (...args) => logs.push(['warn', ...args]),
    error: (...args) => logs.push(['error', ...args]),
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
  const ctx = {
    get: name => (name === 'tools' ? toolsService : provided.get(name)),
    on() {
      return () => {}
    },
    effect(callback) {
      const dispose = callback()
      effects.push(dispose)
      return dispose
    },
    provide(name, value) {
      provided.set(name, value)
      return () => provided.delete(name)
    },
    logger,
  }
  async function unload() {
    for (const dispose of effects.splice(0).reverse()) await dispose?.()
  }
  return { ctx, tools, provided, logs, logger, unload }
}

test('the root bundle provides the dsh-factory service built on the SDK', async () => {
  assert.equal(rootModule.name, 'dsh-factory')
  assert.equal(typeof rootModule.apply, 'function')

  const h = createRootCtx()
  rootModule.apply(h.ctx)
  const factory = h.provided.get('dsh-factory')
  assert.ok(factory, 'the root plugin provides dsh-factory')
  assert.equal(factory.contractVersion, '1.0')
  assert.equal(typeof factory.register, 'function')

  factory.register({
    manifest: manifest(),
    activate: async ctx => {
      await ctx.tools.register({ name: 'echo', description: 'Echo' })
    },
  })
  await factory.whenIdle()
  assert.deepEqual(factory.list().map(s => [s.id, s.status]), [['dsh.example.alpha', 'active']])
  assert.ok(h.tools.has('dsh.example.alpha.echo'))

  await h.unload()
  assert.equal(factory.list()[0].status, 'disposed')
  assert.equal(h.tools.size, 0)
})
