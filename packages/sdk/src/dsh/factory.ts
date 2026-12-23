import {
  CONTRACT_VERSION,
  type CreatorConfig,
  type CreatorManifest,
} from '../contract/index.js'
import type { HostServices } from '../core/context.js'
import { CreatorRegistry, type CreatorStatus } from '../core/registry.js'
import { asCreatorConfig, createContextHostServices, type CordisContextLike } from './host-services.js'
import type { CreatorRegistration, FactoryService } from './plugin.js'

/** One row of the factory's diagnostic snapshot. */
export interface FactoryCreatorStatus {
  readonly id: string
  readonly status: CreatorStatus
  /** Message of the last failure, when there is one. */
  readonly error?: string
}

/**
 * The object the root bundle provides as the `dsh-factory` Cordis service.
 * It owns one shared `ResourceQueue` and one `CreatorRegistry` for every
 * Creator that registers while the factory is loaded.
 */
export interface FactoryRuntime extends FactoryService {
  /** Snapshot of every registered Creator, for diagnostics and tests. */
  list(): readonly FactoryCreatorStatus[]
  /** Resolves once every activation pass scheduled so far has settled. */
  whenIdle(): Promise<void>
  /** Deactivate every active Creator in reverse activation order. Idempotent. */
  disposeAll(): Promise<void>
}

/** A safe, human-readable message for an unknown thrown value. */
export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Build the `dsh-factory` host service on top of a Cordis context.
 *
 * The factory's own context supplies the fallback transport (tools, events,
 * logging, getService) for registrations that carry no per-Creator host. A
 * Creator registered through `defineCreatorPlugin` carries its own HostServices
 * built from the Creator's scope, so its tools land in the right scope while
 * the queue, registry and lifecycle remain shared here.
 */
export function createFactoryService(ctx: CordisContextLike): FactoryRuntime {
  const baseHost = createContextHostServices(ctx, () => ({}))
  const registry = new CreatorRegistry({ host: baseHost })
  const loggedFailures = new WeakSet<object>()
  let pump: Promise<void> | undefined
  let pumpAgain = false

  const reportFailures = (): void => {
    for (const entry of registry.list()) {
      if (entry.status !== 'failed' || loggedFailures.has(entry)) continue
      loggedFailures.add(entry)
      baseHost.log(entry.manifest.id, 'error', `activation failed: ${describeError(entry.error)}`)
    }
  }

  /** One activation pass: activates every discovered Creator in (priority, id) order. */
  const runPass = async (): Promise<void> => {
    await registry.activateAll()
    reportFailures()
  }

  /**
   * Schedule an activation pass. Registrations that arrive while a pass is
   * running trigger another pass after the current one, so no entry is left
   * undiscovered and passes never interleave.
   */
  const schedulePump = (): void => {
    if (pump !== undefined) {
      pumpAgain = true
      return
    }
    pump = Promise.resolve()
      .then(async () => {
        try {
          do {
            pumpAgain = false
            await runPass()
          } while (pumpAgain)
        } catch (error) {
          baseHost.log('dsh-factory', 'error', 'activation pass threw', error)
        }
      })
      .finally(() => {
        pump = undefined
      })
  }

  const whenIdle = async (): Promise<void> => {
    while (pump !== undefined) await pump
  }

  /**
   * Register one Creator. The manifest is validated and the id must be free;
   * a rejected registration is logged and returns a no-op disposer. On success
   * the Creator is activated by the next activation pass, and the returned
   * disposer unregisters it (deactivating it first when it is active).
   */
  const register = (registration: CreatorRegistration): (() => void | Promise<void>) => {
    // Validation happens inside the registry; the cast only lets an invalid
    // registration reach it instead of throwing here.
    const manifest = registration?.manifest as CreatorManifest
    const logId = manifest !== null && typeof manifest === 'object' && typeof manifest.id === 'string'
      ? manifest.id
      : 'dsh-factory'
    const creatorHost = registration.host ?? baseHost
    const boundHost: HostServices = {
      ...creatorHost,
      // The factory owns config: it is exactly the raw config this
      // registration handed over, normalised by the core before validate.
      config: () => asCreatorConfig(registration.config),
    }

    const result = registry.register({
      manifest,
      activate: registration.activate,
      host: boundHost,
    })
    if (!result.ok) {
      baseHost.log(logId, 'error', `registration rejected: ${result.errors.join('; ')}`)
      return () => {}
    }

    schedulePump()
    let disposed = false
    return async () => {
      if (disposed) return
      disposed = true
      await registry.unregister(manifest.id)
    }
  }

  const service: FactoryRuntime = {
    contractVersion: CONTRACT_VERSION,
    register,
    list() {
      return registry.list().map(entry => ({
        id: entry.manifest.id,
        status: entry.status,
        ...(entry.error === undefined ? {} : { error: describeError(entry.error) }),
      }))
    },
    whenIdle,
    async disposeAll() {
      await registry.disposeAll()
    },
  }

  // The factory owns every registered Creator: unload them with the service.
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => service.disposeAll())
  }

  return service
}
