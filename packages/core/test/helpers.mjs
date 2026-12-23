import { CONTRACT_VERSION } from '@morning-start/dsh-factory-contract'

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function manifest(overrides = {}) {
  return {
    id: 'dsh.example.alpha',
    version: '0.1.0',
    displayName: 'Alpha',
    requires: ['tools', 'resources', 'events', 'config'],
    optional: [],
    shared: [],
    configSchema: value => value ?? {},
    contractVersion: CONTRACT_VERSION,
    ...overrides,
  }
}

export function createFakeHost(options = {}) {
  const tools = new Map()
  const listeners = new Map()
  const logs = []
  const configs = { ...(options.configs ?? {}) }
  const services = { ...(options.services ?? {}) }
  const capabilities = new Set(
    options.capabilities ?? ['tools', 'events', 'resources', 'services', 'config'],
  )

  const host = {
    capabilities,
    tools: {
      register(definition) {
        if (tools.has(definition.name)) throw new Error(`duplicate tool ${definition.name}`)
        tools.set(definition.name, definition)
        return () => {
          tools.delete(definition.name)
        }
      },
    },
    events: {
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
    },
    config(creatorId) {
      return configs[creatorId] ?? {}
    },
    log(creatorId, level, message, ...details) {
      logs.push({ creatorId, level, message, details })
    },
    getService(name) {
      return services[name]
    },
  }

  return { host, tools, listeners, logs, configs, services, capabilities }
}
