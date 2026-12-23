import {
  validateManifest,
  type ActivateFn,
  type CreatorConfig,
  type CreatorHandle,
  type CreatorManifest,
} from '../contract/index.js'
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
  /**
   * Per-Creator host endpoints (capabilities, tools, events, log, getService,
   * config). Omit to use the registry-wide host. A factory mounted at Host
   * level passes this so each Creator's tools and events stay in that
   * Creator's own Cordis scope while the queue and registry are shared.
   */
  readonly host?: HostServices
}

export interface CreatorEntry {
  readonly manifest: CreatorManifest
  readonly activate: ActivateFn
  /** Host endpoints bound to this entry (the registry host when none was given). */
  readonly host: HostServices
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
  /** Host used by entries whose descriptor did not carry its own. */
  private readonly fallbackHost: HostServices
  private readonly entries = new Map<string, CreatorEntry>()
  private readonly activeOrder: string[] = []
  /** Entries whose activation was in flight when teardown was requested. */
  private readonly disposeRequested = new WeakSet<CreatorEntry>()
  /** In-flight / finished teardown per entry, so concurrent callers share one run. */
  private readonly teardowns = new WeakMap<CreatorEntry, Promise<void>>()
  private activationCounter = 0

  constructor(options: CreatorRegistryOptions) {
    this.fallbackHost = options.host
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
    const entry: CreatorEntry = {
      manifest,
      activate: descriptor.activate,
      host: descriptor.host ?? this.fallbackHost,
      status: 'discovered',
    }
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
    const host = entry.host
    const missing = manifest.requires.filter(capability => !host.capabilities.has(capability))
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
      const rawConfig = host.config(manifest.id)
      const config = manifest.configSchema(rawConfig) as CreatorConfig
      const context = createCreatorContext(manifest, { queue: this.queue, host, config })
      entry.context = context
      const result = await entry.activate(context.ctx, config)
      entry.handle = result ?? undefined
      entry.status = 'active'
      if (this.entries.get(manifest.id) !== entry || this.disposeRequested.has(entry)) {
        // Unregistered or disposed while activation was in flight: never
        // publish it as active.
        await this.teardown(entry)
        return
      }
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
          host.log(manifest.id, 'error', 'context cleanup after failed activation threw', cleanupError)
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

  /**
   * Deactivate a Creator (when active) and forget it, so the same id can
   * register again. Unknown ids are a no-op. A Creator still activating is
   * torn down as soon as its activation settles instead of becoming active.
   */
  async unregister(id: string): Promise<void> {
    const entry = this.entries.get(id)
    if (entry === undefined) return
    this.entries.delete(id)
    if (entry.status === 'active') await this.teardown(entry)
  }

  /** Deactivate every active Creator in reverse activation order. Idempotent. */
  async disposeAll(): Promise<void> {
    // An activation in flight cannot be cancelled: remember the request so the
    // entry is torn down as soon as its activate() settles.
    for (const entry of this.entries.values()) {
      if (entry.status === 'activating') this.disposeRequested.add(entry)
    }
    const ids = [...this.activeOrder].reverse()
    for (const id of ids) {
      const entry = this.entries.get(id)
      if (entry !== undefined && entry.status === 'active') await this.teardown(entry)
    }
  }

  private teardown(entry: CreatorEntry): Promise<void> {
    const existing = this.teardowns.get(entry)
    if (existing !== undefined) return existing
    const task = this.runTeardown(entry)
    this.teardowns.set(entry, task)
    return task
  }

  private async runTeardown(entry: CreatorEntry): Promise<void> {
    const handle = entry.handle
    entry.handle = undefined
    if (handle !== undefined) {
      try {
        await handle.deactivate()
      } catch (error) {
        entry.error = error
        entry.host.log(entry.manifest.id, 'error', 'creator deactivate threw', error)
      }
    }
    const context = entry.context
    entry.context = undefined
    if (context !== undefined) {
      try {
        await context.dispose()
      } catch (error) {
        entry.host.log(entry.manifest.id, 'error', 'creator context cleanup threw', error)
      }
    }
    entry.status = 'disposed'
    const orderIndex = this.activeOrder.lastIndexOf(entry.manifest.id)
    if (orderIndex >= 0) this.activeOrder.splice(orderIndex, 1)
  }
}
