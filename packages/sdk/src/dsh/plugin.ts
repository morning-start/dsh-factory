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
  /**
   * Transport endpoints built from the Creator's own Cordis scope (tools,
   * events, log, getService, capabilities and config). An installed factory
   * uses these for this Creator, so its tools and listeners stay in its scope
   * while the shared queue and registry come from the factory. Optional for
   * programmatic registrations: the factory's own context is the fallback.
   */
  readonly host?: HostServices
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

/**
 * The slice of Standard Schema v1 that Cordis reads from a plugin's `Config`.
 * Cordis validates a plugin's config through `Config['~standard'].validate`
 * before calling `apply`; a plain callable is not enough there.
 */
export interface CordisConfigSchema {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: string
    readonly validate: (value: unknown) =>
      | { readonly value: unknown }
      | { readonly issues: readonly { readonly message: string; readonly path?: readonly PropertyKey[] }[] }
  }
}

/**
 * Config validation belongs to the factory core (`manifest.configSchema`), so
 * the Cordis-facing `Config` is a pass-through Standard Schema: Cordis hands
 * the raw row config to `apply`, and the registry validates/normalises it once
 * before calling `activate` — the same single path in hosted and local mode.
 */
function createCordisConfigSchema(): CordisConfigSchema {
  return {
    '~standard': {
      version: 1,
      vendor: 'dsh-factory',
      validate: value => ({ value }),
    },
  }
}

/** What `defineCreatorPlugin` returns: the three faces a DSH plugin exports. */
export interface CreatorPluginModule {
  readonly name: string
  readonly Config: CordisConfigSchema
  /**
   * Cordis service dependencies of the plugin itself. Only `tools` is a real
   * DSH service: when the manifest requires it, Cordis waits for the tools
   * service before calling `apply`, so the Creator never activates before the
   * capability it requires exists. Re-export it together with `name`,
   * `Config` and `apply` (e.g. `export const { name, Config, inject, apply }`).
   */
  readonly inject?: readonly string[]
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
/** Cordis `FiberState.ACTIVE` (see @deepseek-ai/cordis): the only state where
 *  the Creator plugin is still running and may restart its local runtime. */
const CORDIS_FIBER_ACTIVE = 2

function contextIsActive(ctx: CordisContextLike): boolean {
  const state = ctx.fiber?.state
  // No fiber field (plain host / test double): assume active; the explicit
  // pluginStopped flag still covers unload on those hosts.
  return state === undefined || state === CORDIS_FIBER_ACTIVE
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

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
 * - installed `dsh-factory` service → register there; the factory owns the
 *   shared queue/registry and passes its own `CreatorContext` to `activate`.
 * - no factory → build `HostServices` from this Cordis context, run the same
 *   core locally (a per-plugin runtime), and dispose on unload.
 *
 * On a real Cordis context the choice is reactive: `ctx.inject(['dsh-factory'])`
 * waits for the service, so a factory that loads after the Creator takes over
 * from the local runtime, and a factory that unloads hands the Creator back to
 * a fresh local runtime (when the Creator plugin itself is still active).
 */
export function defineCreatorPlugin(
  manifest: CreatorManifest,
  activate: ActivateFn,
  options: DefineCreatorOptions = {},
): CreatorPluginModule {
  const fallback = options.fallback !== false
  const inject = manifest.requires.includes('tools') ? ['tools'] : []

  const run = async (ctx: CordisContextLike, config: unknown): Promise<void> => {
    // Same adapter feeds both paths: in hosted mode the factory uses it as
    // this Creator's per-scope transport; in fallback mode the local registry
    // uses it directly. Capabilities are sampled live from the context.
    const creatorHost = createLocalHostServices(ctx, manifest, config)

    // ---- local (degraded) runtime, transitions serialized -----------------
    let wantLocal = false
    let local: CreatorRegistry | undefined
    let localOps: Promise<void> = Promise.resolve()

    const runLocalStart = async (): Promise<void> => {
      if (!wantLocal || local !== undefined) return
      const registry = new CreatorRegistry({ host: creatorHost })
      const registered = registry.register({ manifest, activate })
      if (!registered.ok) {
        logLine(ctx, 'error', `[dsh-factory] "${manifest.id}" has an invalid registration: ${registered.errors.join('; ')}`)
        return
      }
      local = registry
      await registry.activateAll()
      if (wantLocal && local === registry) {
        const entry = registry.get(manifest.id)
        if (entry?.status !== 'active') {
          const reason = entry?.error instanceof Error ? entry.error.message : String(entry?.error ?? 'unknown error')
          logLine(
            ctx,
            'error',
            `[dsh-factory] "${manifest.id}" failed to activate in fallback mode: ${reason}`,
          )
        }
      } else if (local === registry) {
        // Stop requested while activation was still running.
        local = undefined
        await registry.disposeAll()
      }
    }

    const runLocalStop = async (): Promise<void> => {
      const registry = local
      local = undefined
      if (registry !== undefined) await registry.disposeAll()
    }

    const setLocal = (on: boolean): Promise<void> => {
      wantLocal = on
      const next = localOps
        .then(() => (on ? runLocalStart() : runLocalStop()))
        .catch(error => {
          logLine(ctx, 'error', `[dsh-factory] "${manifest.id}" local runtime error: ${errorMessage(error)}`)
        })
      localOps = next
      return next
    }

    let pluginStopped = false
    if (fallback && typeof ctx.effect === 'function') {
      ctx.effect(() => () => {
        pluginStopped = true
        return setLocal(false)
      })
    }

    const registerManaged = async (factoryCtx: CordisContextLike): Promise<void> => {
      const factory = asFactoryService(factoryCtx.get(FACTORY_SERVICE_NAME))
      if (factory === undefined) return

      // Drop the degraded runtime before the shared one takes over.
      await setLocal(false)

      let dispose: void | (() => void | Promise<void>)
      try {
        dispose = factory.register({ manifest, activate, config, host: creatorHost })
      } catch (error) {
        logLine(ctx, 'error', `[dsh-factory] "${manifest.id}" registration with the installed factory threw: ${errorMessage(error)}`)
        if (fallback) await setLocal(true)
        return
      }

      factoryCtx.effect?.(() => async () => {
        await dispose?.()
        // Factory went away while this Creator plugin is still alive:
        // resume the local fallback. During the Creator's own unload the
        // parent fiber is not ACTIVE, so nothing is restarted.
        if (fallback && !pluginStopped && contextIsActive(ctx)) {
          void setLocal(true)
        }
      })
    }

    if (typeof ctx.inject === 'function') {
      // Reactive path: Cordis re-runs the callback whenever the factory
      // service (re)appears and runs our cleanup when it disappears.
      const fiber = ctx.inject([FACTORY_SERVICE_NAME], async (factoryCtx: CordisContextLike) => {
        await registerManaged(factoryCtx)
      })
      try {
        // When the factory already exists the callback has run by the time
        // this settles; when it does not, this resolves without waiting.
        await (fiber as PromiseLike<unknown>)
      } catch (error) {
        logLine(ctx, 'error', `[dsh-factory] "${manifest.id}" factory injection failed: ${errorMessage(error)}`)
      }

      // Decide by what exists now: the factory may have arrived while we
      // awaited the inject fiber (and registerManaged already took over).
      if (ctx.get(FACTORY_SERVICE_NAME) === undefined) {
        if (fallback) await setLocal(true)
        else logLine(ctx, 'warn', `[dsh-factory] "${manifest.id}" skipped: dsh-factory is not installed and fallback is disabled`)
      }
      return
    }

    // Plain hosts without Cordis inject: one-shot decision at apply time.
    const factory = asFactoryService(ctx.get(FACTORY_SERVICE_NAME))
    if (factory !== undefined) {
      const dispose = factory.register({ manifest, activate, config, host: creatorHost })
      hookCleanup(ctx, dispose)
      return
    }

    if (!fallback) {
      logLine(ctx, 'warn', `[dsh-factory] "${manifest.id}" skipped: dsh-factory is not installed and fallback is disabled`)
      return
    }

    await setLocal(true)
  }

  return {
    name: manifest.id,
    Config: createCordisConfigSchema(),
    ...(inject.length > 0 ? { inject } : {}),

    async apply(ctx: CordisContextLike, config?: unknown): Promise<void> {
      if (
        manifest.requires.includes('tools') &&
        typeof ctx.inject === 'function' &&
        ctx.get('tools') === undefined
      ) {
        // The module-level `inject` export can be lost when a Creator only
        // re-exports name/Config/apply. Defer the entire body until the tools
        // service exists so activation cannot race the host's boot order.
        ctx.inject(['tools'], (toolsCtx: CordisContextLike) => run(toolsCtx, config))
        return
      }
      await run(ctx, config)
    },
  }
}
