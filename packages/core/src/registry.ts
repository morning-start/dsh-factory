import {
  validateManifest,
  type ActivateFn,
  type CreatorConfig,
  type CreatorHandle,
  type CreatorManifest,
} from '@morning-start/dsh-factory-contract'
import {
  createCreatorContext,
  type CreatorContextHandle,
  type HostServices,
} from './context.js'
import { FactoryError } from './errors.js'
import { ResourceQueue } from './queue.js'

export type CreatorStatus = 'discovered' | 'activating' | 'active' | 'failed' | 'disposed'

export interface CreatorDescriptor {
  readonly manifest: CreatorManifest
  readonly activate: ActivateFn
}

export interface CreatorEntry {
  readonly manifest: CreatorManifest
  readonly activate: ActivateFn
  status: CreatorStatus
  /** Last failure (activation, deactivation, cleanup). */
  error?: unknown
  /** Handle returned by `activate`, while active. */
  handle?: CreatorHandle
  context?: CreatorContextHandle
  /** 0-based position in the activation order. */
  activationOrder?: number
}

export interface RegisterResult {
  readonly ok: boolean
  readonly entry?: CreatorEntry
  readonly errors: readonly string[]
}

export interface CreatorRegistryOptions {
  readonly host: HostServices
  /** Share one queue between several registries, or omit to create one. */
  readonly queue?: ResourceQueue
}

const DEFAULT_PRIORITY = 100

function compareForActivation(a: CreatorEntry, b: CreatorEntry): number {
  const priority = (a.manifest.priority ?? DEFAULT_PRIORITY) - (b.manifest.priority ?? DEFAULT_PRIORITY)
  if (priority !== 0) return priority
  if (a.manifest.id < b.manifest.id) return -1
  if (a.manifest.id > b.manifest.id) return 1
  return 0
}

/**
 * Discover → validate → order → activate → reverse teardown.
 *
 * States: discovered → activating → active → disposed, or activating → failed.
 * A failed or invalid Creator never prevents the others from activating or
 * being disposed. Deactivation is idempotent and runs in reverse activation
 * order.
 */
export class CreatorRegistry {
  readonly queue: ResourceQueue
  private readonly host: HostServices
  private readonly entries = new Map<string, CreatorEntry>()
  private readonly activeOrder: string[] = []
  private activationCounter = 0

  constructor(options: CreatorRegistryOptions) {
    this.host = options.host
    this.queue = options.queue ?? new ResourceQueue()
  }

  /**
   * Register a Creator descriptor. Invalid manifests and duplicate ids are
   * refused without touching the existing entry.
   */
  register(descriptor: CreatorDescriptor): RegisterResult {
    const manifest = descriptor?.manifest
    const validation = validateManifest(manifest)
    if (!validation.ok) return { ok: false, errors: validation.errors }
    if (typeof descriptor.activate !== 'function') {
      return { ok: false, errors: ['activate must be a function'] }
    }
    const id = manifest.id
    const existing = this.entries.get(id)
    if (existing !== undefined) {
      return { ok: false, entry: existing, errors: [`creator id "${id}" is already registered`] }
    }
    const entry: CreatorEntry = { manifest, activate: descriptor.activate, status: 'discovered' }
    this.entries.set(id, entry)
    return { ok: true, entry, errors: [] }
  }

  get(id: string): CreatorEntry | undefined {
    return this.entries.get(id)
  }

  list(): readonly CreatorEntry[] {
    return [...this.entries.values()]
  }

  /**
   * Activate every discovered Creator in (priority, id) order. Later
   * activations run after earlier ones settle; a failure is recorded on its own
   * entry and the loop continues.
   */
  async activateAll(): Promise<void> {
    const ordered = this.list()
      .filter(entry => entry.status === 'discovered')
      .sort(compareForActivation)
    for (const entry of ordered) await this.activateEntry(entry)
  }

  /** Activate one registered Creator if it is still `discovered`. */
  async activate(id: string): Promise<CreatorEntry | undefined> {
    const entry = this.entries.get(id)
    if (entry === undefined) return undefined
    await this.activateEntry(entry)
    return entry
  }

  private async activateEntry(entry: CreatorEntry): Promise<void> {
    if (entry.status !== 'discovered') return
    const manifest = entry.manifest
    const missing = manifest.requires.filter(capability => !this.host.capabilities.has(capability))
    if (missing.length > 0) {
      entry.status = 'failed'
      entry.error = new FactoryError(
        'CAPABILITY_UNAVAILABLE',
        `creator "${manifest.id}" requires unavailable capabilities: ${missing.join(', ')}`,
      )
      return
    }

    entry.status = 'activating'
    try {
      const rawConfig = this.host.config(manifest.id)
      const config = manifest.configSchema(rawConfig) as CreatorConfig
      const context = createCreatorContext(manifest, { queue: this.queue, host: this.host, config })
      entry.context = context
      const result = await entry.activate(context.ctx, config)
      entry.handle = result ?? undefined
      entry.status = 'active'
      entry.activationOrder = this.activationCounter++
      this.activeOrder.push(manifest.id)
    } catch (error) {
      entry.status = 'failed'
      entry.error = error
      entry.handle = undefined
      const context = entry.context
      entry.context = undefined
      if (context !== undefined) {
        try {
          await context.dispose()
        } catch (cleanupError) {
          this.host.log(manifest.id, 'error', 'context cleanup after failed activation threw', cleanupError)
        }
      }
    }
  }

  /** Deactivate one active Creator. Unknown or non-active ids are a no-op. */
  async deactivate(id: string): Promise<void> {
    const entry = this.entries.get(id)
    if (entry === undefined || entry.status !== 'active') return
    await this.teardown(entry)
  }

  /** Deactivate every active Creator in reverse activation order. Idempotent. */
  async disposeAll(): Promise<void> {
    const ids = [...this.activeOrder].reverse()
    for (const id of ids) {
      const entry = this.entries.get(id)
      if (entry !== undefined && entry.status === 'active') await this.teardown(entry)
    }
  }

  private async teardown(entry: CreatorEntry): Promise<void> {
    const handle = entry.handle
    entry.handle = undefined
    if (handle !== undefined) {
      try {
        await handle.deactivate()
      } catch (error) {
        entry.error = error
        this.host.log(entry.manifest.id, 'error', 'creator deactivate threw', error)
      }
    }
    const context = entry.context
    entry.context = undefined
    if (context !== undefined) {
      try {
        await context.dispose()
      } catch (error) {
        this.host.log(entry.manifest.id, 'error', 'creator context cleanup threw', error)
      }
    }
    entry.status = 'disposed'
  }
}
