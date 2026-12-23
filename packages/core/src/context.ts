import {
  isSharedKey,
  qualifyKey,
  sharedKeyName,
  type CapabilityName,
  type CreatorConfig,
  type CreatorContext,
  type CreatorManifest,
  type CreatorToolDefinition,
  type LogLevel,
  type TaskOptions,
} from '@morning-start/dsh-factory-contract'
import { FactoryError } from './errors.js'
import type { ResourceQueue } from './queue.js'

/** The slice of the host tool registry the orchestration core needs. */
export interface HostToolRegistry {
  /** Register a qualified tool definition; returns the disposer that removes it. */
  register(definition: CreatorToolDefinition): () => void
}

/** The slice of the host event bus the orchestration core needs. */
export interface HostEventBus {
  on(event: string, handler: (...args: any[]) => void): (() => void) | void
  off?(event: string, handler: (...args: any[]) => void): void
}

/**
 * What the DSH host adapter must supply to the core. Every callback is the
 * host's responsibility: the core never imports Cordis or DSH types.
 */
export interface HostServices {
  /** Capabilities this host currently provides; checked against `manifest.requires`. */
  readonly capabilities: ReadonlySet<CapabilityName>
  readonly tools: HostToolRegistry
  readonly events: HostEventBus
  config(creatorId: string): CreatorConfig
  log(creatorId: string, level: LogLevel, message: string, ...details: unknown[]): void
  getService?<T = unknown>(name: string): T | undefined
}

export interface CreatorContextDependencies {
  readonly queue: ResourceQueue
  readonly host: HostServices
  /** Already validated / normalised through `manifest.configSchema`. */
  readonly config: CreatorConfig
}

export interface CreatorContextHandle {
  readonly ctx: CreatorContext
  /**
   * Idempotent. Calls the disposer of every tool and event listener the Creator
   * registered through this context. Synchronous host disposers are invoked
   * directly (never queued behind possibly stuck business work).
   */
  dispose(): Promise<void>
}

const TOOL_NAME_PATTERN = /^[A-Za-z0-9_-]+$/
const TOOLS_QUEUE_KEY = 'tools'

function isDeclared(manifest: CreatorManifest, capability: CapabilityName): boolean {
  return manifest.requires.includes(capability) || (manifest.optional ?? []).includes(capability)
}

/**
 * Build the controlled CreatorContext for one Creator: namespacing, capability
 * checks, the tools queue, event auto-tracking, and cleanup.
 */
export function createCreatorContext(
  manifest: CreatorManifest,
  deps: CreatorContextDependencies,
): CreatorContextHandle {
  const { queue, host, config } = deps
  const creatorId = manifest.id
  const toolDisposers = new Map<string, () => void>()
  const eventDisposers: Array<() => void> = []
  let disposed = false

  const requireCapability = (capability: CapabilityName): void => {
    if (!isDeclared(manifest, capability)) {
      throw new FactoryError(
        'CAPABILITY_NOT_DECLARED',
        `creator "${creatorId}" uses ${capability} without declaring it in requires/optional`,
      )
    }
  }

  const assertBareToolName = (name: unknown): string => {
    if (typeof name !== 'string' || !TOOL_NAME_PATTERN.test(name)) {
      throw new FactoryError(
        'TOOL_NAME_INVALID',
        `tool name "${String(name)}" must be a bare name (letters, digits, "_" or "-") without a namespace prefix`,
      )
    }
    return name
  }

  const queueResource = <T>(key: string, run: () => T | Promise<T>, opts?: TaskOptions): Promise<T> => {
    requireCapability('resources')
    const qualified = qualifyKey(creatorId, key)
    if (isSharedKey(qualified)) {
      const sharedName = sharedKeyName(qualified)
      if (sharedName === undefined || !(manifest.shared ?? []).includes(sharedName)) {
        throw new FactoryError(
          'SHARED_RESOURCE_NOT_ALLOWED',
          `creator "${creatorId}" may not access shared resource "${qualified}" (declare it in manifest.shared)`,
        )
      }
    }
    return queue.enqueue(qualified, {
      creatorId,
      run,
      timeoutMs: opts?.timeoutMs,
      priority: opts?.priority,
    })
  }

  const resources: CreatorContext['resources'] = {
    read: <T>(key: string, run: () => T | Promise<T>, opts?: TaskOptions) => queueResource(key, run, opts),
    write: <T>(key: string, run: () => T | Promise<T>, opts?: TaskOptions) => queueResource(key, run, opts),
  }

  // Both methods are async so that a capability/name failure is a rejected
  // promise, matching the `Promise<...>` contract.
  const tools: CreatorContext['tools'] = {
    async register(definition: CreatorToolDefinition): Promise<void> {
      requireCapability('tools')
      const bareName = assertBareToolName(definition?.name)
      const qualifiedName = `${creatorId}.${bareName}`
      await queue.enqueue(TOOLS_QUEUE_KEY, {
        creatorId,
        run: () => {
          const disposer = host.tools.register({ ...definition, name: qualifiedName })
          toolDisposers.set(qualifiedName, disposer)
        },
      })
    },
    async unregister(name: string): Promise<void> {
      requireCapability('tools')
      const qualifiedName = `${creatorId}.${assertBareToolName(name)}`
      await queue.enqueue(TOOLS_QUEUE_KEY, {
        creatorId,
        run: () => {
          const disposer = toolDisposers.get(qualifiedName)
          if (disposer === undefined) {
            throw new FactoryError('TOOL_NOT_REGISTERED', `tool "${qualifiedName}" is not registered`)
          }
          toolDisposers.delete(qualifiedName)
          disposer()
        },
      })
    },
  }

  const on: CreatorContext['on'] = (event, handler) => {
    requireCapability('events')
    if (typeof event !== 'string' || event.length === 0) throw new TypeError('event must be a non-empty string')
    if (typeof handler !== 'function') throw new TypeError('event handler must be a function')
    const disposer = host.events.on(event, handler)
    if (typeof disposer === 'function') {
      eventDisposers.push(disposer)
      return
    }
    const off = host.events.off
    if (off !== undefined) {
      eventDisposers.push(() => off.call(host.events, event, handler))
      return
    }
    throw new FactoryError('HOST_CONTRACT', 'host event bus must return a disposer or implement off()')
  }

  const ctx: CreatorContext = {
    creatorId,
    resources,
    tools,
    on,
    config,
    log(level, message, ...details) {
      host.log(creatorId, level, message, ...details)
    },
    getService<T = unknown>(name: string): T | undefined {
      requireCapability('services')
      return host.getService?.(name) as T | undefined
    },
  }

  const dispose = async (): Promise<void> => {
    if (disposed) return
    disposed = true
    for (const [name, disposer] of [...toolDisposers]) {
      toolDisposers.delete(name)
      try {
        disposer()
      } catch (error) {
        host.log(creatorId, 'error', `tool disposer for "${name}" threw during cleanup`, error)
      }
    }
    for (const disposer of eventDisposers.splice(0)) {
      try {
        disposer()
      } catch (error) {
        host.log(creatorId, 'error', 'event disposer threw during cleanup', error)
      }
    }
  }

  return { ctx, dispose }
}
