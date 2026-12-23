import type { ActivateFn, CreatorManifest } from '../contract/index.js'
import type { HostServices } from '../core/context.js'
import { CreatorRegistry } from '../core/registry.js'
import { createLocalHostServices, type CordisContextLike } from './host-services.js'

/** What a Creator hands to the installed factory. */
export interface CreatorRegistration {
  readonly manifest: CreatorManifest
  readonly activate: ActivateFn
  /** Raw config the creator plugin received from DSH (validated by the factory). */
  readonly config?: unknown
}

/**
 * The `dsh-factory` Cordis service contract. The installed factory bundle
 * provides an object of this shape; `defineCreatorPlugin` looks it up with
 * `ctx.get('dsh-factory')`.
 */
export interface FactoryService {
  /** Contract version the factory implements (compare with CONTRACT_VERSION). */
  readonly contractVersion: string
  /**
   * Register one Creator with the running factory. Returns a disposer that
   * unregisters (and deactivates) it when the Creator plugin unloads.
   */
  register(registration: CreatorRegistration): () => void | Promise<void>
}

/** What `defineCreatorPlugin` returns: the three faces a DSH plugin exports. */
export interface CreatorPluginModule {
  readonly name: string
  readonly Config: CreatorManifest['configSchema']
  readonly apply: (ctx: CordisContextLike, config?: unknown) => void | Promise<void>
}

export interface DefineCreatorOptions {
  /**
   * When `dsh-factory` is not installed, build a local runtime and activate
   * anyway. Default `true`. Set `false` to require the installed factory.
   */
  readonly fallback?: boolean
}

const FACTORY_SERVICE_NAME = 'dsh-factory'

/** Structural check for the `dsh-factory` service. */
export function asFactoryService(value: unknown): FactoryService | undefined {
  if (value !== null && typeof value === 'object' && typeof (value as FactoryService).register === 'function') {
    return value as FactoryService
  }
  return undefined
}

function hookCleanup(ctx: CordisContextLike, cleanup: () => void | Promise<void>): void {
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => cleanup)
    return
  }
  // Without ctx.effect there is no fiber to attach to; DSH's context always
  // has it. A test double can omit it and call the returned disposer itself.
}

function logLine(ctx: CordisContextLike, level: 'info' | 'warn' | 'error', message: string): void {
  const logger = ctx.logger
  const method = logger?.[level]
  if (typeof method === 'function') {
    method.call(logger, message)
    return
  }
  if (level === 'error') console.error(message)
  else if (level === 'warn') console.warn(message)
  else console.info(message)
}

/**
 * Wrap a Creator's manifest + activate into the three faces a DSH plugin
 * exports (`name`, `Config`, `apply`), choosing at apply time between the
 * installed factory and an embedded local runtime.
 *
 * - installed `dsh-factory` service → register there; it owns the shared
 *   queue/registry and passes its own `CreatorContext` to `activate`.
 * - no factory → build `HostServices` from this Cordis context, run the same
 *   core locally (a per-plugin runtime), and dispose on unload.
 */
export function defineCreatorPlugin(
  manifest: CreatorManifest,
  activate: ActivateFn,
  options: DefineCreatorOptions = {},
): CreatorPluginModule {
  const fallback = options.fallback !== false

  return {
    name: manifest.id,
    Config: manifest.configSchema,

    async apply(ctx: CordisContextLike, config?: unknown): Promise<void> {
      const factory = asFactoryService(ctx.get(FACTORY_SERVICE_NAME))
      if (factory !== undefined) {
        const dispose = factory.register({ manifest, activate, config })
        hookCleanup(ctx, dispose)
        return
      }

      if (!fallback) {
        logLine(ctx, 'warn', `[dsh-factory] "${manifest.id}" skipped: dsh-factory is not installed and fallback is disabled`)
        return
      }

      const host: HostServices = createLocalHostServices(ctx, manifest, config)
      const registry = new CreatorRegistry({ host })
      const registered = registry.register({ manifest, activate })
      if (!registered.ok) {
        logLine(ctx, 'error', `[dsh-factory] "${manifest.id}" has an invalid registration: ${registered.errors.join('; ')}`)
        return
      }
      hookCleanup(ctx, () => registry.disposeAll())
      await registry.activateAll()

      const entry = registry.get(manifest.id)
      if (entry?.status !== 'active') {
        const reason = entry?.error instanceof Error ? entry.error.message : String(entry?.error ?? 'unknown error')
        logLine(
          ctx,
          'error',
          `[dsh-factory] "${manifest.id}" failed to activate in fallback mode: ${reason}`,
        )
      }
    },
  }
}
