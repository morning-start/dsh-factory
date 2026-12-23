import type {
  CapabilityName,
  CreatorConfig,
  CreatorManifest,
  CreatorToolDefinition,
  LogLevel,
} from '../contract/index.js'
import type { HostServices } from '../core/context.js'
import { FactoryError } from '../core/errors.js'

/** The slice of a Cordis logger this adapter uses. */
export interface CordisLoggerLike {
  info?(message: string, ...args: unknown[]): void
  warn?(message: string, ...args: unknown[]): void
  error?(message: string, ...args: unknown[]): void
}

/** The slice of the DSH tools service (`ctx.tools`) this adapter uses. */
export interface CordisToolsLike {
  register(definition: CreatorToolDefinition): () => void
}

/**
 * The minimal Cordis/DSH context shape `defineCreatorPlugin` reads. Kept
 * structural so this package does not depend on `@deepseek-ai/cordis`.
 */
export interface CordisContextLike {
  /** Cordis `ctx.get(name)` reads a service without declaring it in `inject`. */
  get(name: string): unknown
  on?(event: string, handler: (...args: any[]) => void): (() => void) | void
  /** Cordis `ctx.effect(() => cleanup)` hooks cleanup onto the plugin fiber. */
  effect?(callback: () => void | (() => void)): unknown
  logger?: CordisLoggerLike
  /**
   * Cordis `ctx.inject(deps, callback)`: run the callback while every named
   * service exists, unload it when one disappears, and run it again when the
   * services come back. Optional so test doubles and plain hosts can omit it.
   */
  inject?(deps: string[], callback: (ctx: CordisContextLike) => unknown): unknown
  /**
   * Cordis fiber state (0 pending, 1 loading, 2 active, 3 failed, 4 disposed,
   * 5 unloading). Used only to decide whether a factory removal should restart
   * the local runtime; absent on non-Cordis test doubles.
   */
  fiber?: { readonly state?: number }
}

const FACTORY_CAPABILITIES: CapabilityName[] = ['resources', 'services', 'config']

function hasToolsService(ctx: CordisContextLike): boolean {
  const tools = ctx.get('tools') as Partial<CordisToolsLike> | undefined
  return tools !== undefined && tools !== null && typeof tools.register === 'function'
}

/**
 * A live `ReadonlySet` view: DSH provides services (notably `tools`) as their
 * own fibers activate, so availability must be sampled when asked instead of
 * frozen when the Creator's apply happened to run.
 */
function createCapabilitiesView(ctx: CordisContextLike): ReadonlySet<CapabilityName> {
  const snapshot = (): Set<CapabilityName> => {
    const set = new Set<CapabilityName>(FACTORY_CAPABILITIES)
    if (hasToolsService(ctx)) set.add('tools')
    if (typeof ctx.on === 'function') set.add('events')
    return set
  }
  const view = {
    has(capability: CapabilityName): boolean {
      if (FACTORY_CAPABILITIES.includes(capability)) return true
      if (capability === 'tools') return hasToolsService(ctx)
      if (capability === 'events') return typeof ctx.on === 'function'
      return false
    },
    get size() {
      return snapshot().size
    },
    [Symbol.iterator]: () => snapshot()[Symbol.iterator](),
    values: () => snapshot().values(),
    keys: () => snapshot().values(),
    entries: () => snapshot().entries(),
    forEach: (callback: (value: CapabilityName, value2: CapabilityName, set: ReadonlySet<CapabilityName>) => void, thisArg?: unknown) => {
      snapshot().forEach(value => callback.call(thisArg, value, value, view))
    },
  }
  return view as unknown as ReadonlySet<CapabilityName>
}

/** Normalise a raw config into the plain object `HostServices.config` promises. */
export function asCreatorConfig(value: unknown): CreatorConfig {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as CreatorConfig)
    : {}
}

/**
 * Adapt a Cordis/DSH context into `HostServices`, with config supplied by the
 * caller. Shared by the local fallback and the installed factory.
 *
 * Capabilities are derived from what actually exists on the context: tools
 * only when `ctx.get('tools')` yields a registry, events only when `ctx.on`
 * exists. The rest (`resources`, `services`, `config`) are always available.
 */
export function createContextHostServices(
  ctx: CordisContextLike,
  configFor: (creatorId: string) => CreatorConfig,
): HostServices {
  const capabilities = createCapabilitiesView(ctx)

  const toolsAdapter: HostServices['tools'] = {
    register(definition) {
      const tools = ctx.get('tools') as Partial<CordisToolsLike> | undefined
      if (tools === undefined || tools === null || typeof tools.register !== 'function') {
        throw new FactoryError('CAPABILITY_UNAVAILABLE', 'the tools service is not available on this host')
      }
      return tools.register(definition)
    },
  }

  const events: HostServices['events'] = {
    on(event, handler) {
      if (typeof ctx.on !== 'function') {
        throw new FactoryError('CAPABILITY_UNAVAILABLE', 'the events service is not available on this host')
      }
      return ctx.on(event, handler)
    },
  }

  const log = (id: string, level: LogLevel, message: string, ...details: unknown[]): void => {
    const line = `[${id}] ${message}`
    const logger = ctx.logger
    const method = logger?.[level]
    if (typeof method === 'function') {
      method.call(logger, line, ...details)
      return
    }
    if (level === 'error') console.error(line, ...details)
    else if (level === 'warn') console.warn(line, ...details)
    else console.info(line, ...details)
  }

  return {
    capabilities,
    tools: toolsAdapter,
    events,
    config: configFor,
    log,
    getService: <T = unknown>(name: string): T | undefined => ctx.get(name) as T | undefined,
  }
}

/**
 * HostServices for one Creator in fallback mode: the context's real services,
 * with the Creator's own raw config as its only config.
 */
export function createLocalHostServices(
  ctx: CordisContextLike,
  manifest: CreatorManifest,
  rawConfig: unknown,
): HostServices {
  return createContextHostServices(ctx, id => (id === manifest.id ? asCreatorConfig(rawConfig) : {}))
}
