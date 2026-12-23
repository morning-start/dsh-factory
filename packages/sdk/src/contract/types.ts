/**
 * DSH Factory Creator contract — shared type surface.
 *
 * This package is types + pure functions only: no DSH runtime import, no
 * `dsh.bundle`, no state. A third-party Creator depends on it for the shape of
 * its manifest and the context it is given; the orchestration core in this
 * same package implements that context.
 */

/** Protocol version spoken by this package. Major must match the host's. */
export const CONTRACT_VERSION = '1.0' as const
export type ContractVersion = typeof CONTRACT_VERSION

/**
 * Capabilities a Creator may declare in `requires` / `optional`.
 *
 * - `tools`     — register/unregister tools through `ctx.tools`
 * - `events`    — subscribe through `ctx.on` (auto-reclaimed on deactivate)
 * - `resources` — use `ctx.resources.read/write` (private or declared shared keys)
 * - `services`  — probe host services through `ctx.getService`
 * - `config`    — receive a validated config (always supplied; declared for clarity)
 */
export const CAPABILITIES = ['tools', 'events', 'resources', 'services', 'config'] as const
export type CapabilityName = (typeof CAPABILITIES)[number]

/** What kind of artefact a Creator produces. Closed set for contract 1.x. */
export const OUTPUT_KINDS = ['tool', 'client', 'preset', 'skill', 'config', 'bundle'] as const
export type CreatorOutputKind = (typeof OUTPUT_KINDS)[number]

export type LogLevel = 'info' | 'warn' | 'error'

/** Validated config handed to a Creator. Always a plain, read-only object. */
export type CreatorConfig = Readonly<Record<string, unknown>>

/**
 * A config schema: callable with the raw config, returns the normalised config.
 * `@deepseek-ai/schemastery` schemas satisfy this shape.
 */
export interface CreatorConfigSchema<T = unknown> {
  (value: unknown): T
}

/**
 * Static declaration of a Creator. Read-only once exported: the host never
 * mutates a manifest.
 */
export interface CreatorManifest {
  /** Globally unique id, lowercase namespaced form: `dsh.<domain>.<name>`. */
  readonly id: string
  /** Semver of the Creator package's contract-facing surface. */
  readonly version: string
  /** Human-facing name. */
  readonly displayName: string
  readonly description?: string
  /** What the Creator produces. */
  readonly outputKind?: CreatorOutputKind
  /** Capabilities the host must provide before this Creator may activate. */
  readonly requires: readonly CapabilityName[]
  /** Capabilities that are nice to have; the Creator must degrade when absent. */
  readonly optional?: readonly CapabilityName[]
  /** Names of `shared:<name>` resources this Creator may touch. */
  readonly shared?: readonly string[]
  /** Validates and normalises the Creator's raw config before activation. */
  readonly configSchema: CreatorConfigSchema
  /** Lower number activates first; default 100. Ties break by id. */
  readonly priority?: number
  /** Contract version this Creator was written against (see CONTRACT_VERSION). */
  readonly contractVersion: ContractVersion
}

/** Options accepted by a queued resource operation. */
export interface TaskOptions {
  /**
   * Execution timeout in milliseconds, counted from when the task starts
   * running (queue wait is not counted). On expiry the caller's promise rejects
   * with `QUEUE_TIMEOUT`; the underlying run is not forcibly cancelled.
   */
  timeoutMs?: number
  /** Lower number runs first within a key; same priority is FIFO. Default 100. */
  priority?: number
}

/**
 * Tool definition passed to `ctx.tools.register`. `name` is a bare name — the
 * host qualifies it as `<creatorId>.<name>`. Everything else is forwarded to
 * the host tool registry unchanged.
 */
export interface CreatorToolDefinition {
  name: string
  description?: string
  [key: string]: unknown
}

/** Lifecycle handle returned by `activate`. */
export interface CreatorHandle {
  /** Must be idempotent: the host may call it more than once. */
  deactivate(): void | Promise<void>
  /** Optional health probe for diagnostics. */
  health?(): { ok: boolean; message?: string }
}

/**
 * The only surface a Creator sees. It cannot reach the underlying Cordis
 * context, the raw queue, or another Creator's namespace.
 */
export interface CreatorContext {
  readonly creatorId: string
  resources: {
    /** Run a read task on a (namespaced) resource key through the host queue. */
    read<T>(key: string, run: () => T | Promise<T>, opts?: TaskOptions): Promise<T>
    /** Run a write task on a (namespaced) resource key through the host queue. */
    write<T>(key: string, run: () => T | Promise<T>, opts?: TaskOptions): Promise<T>
  }
  tools: {
    /** Register a tool; the host prefixes `<creatorId>.` onto the name. */
    register(definition: CreatorToolDefinition): Promise<void>
    /** Unregister a previously registered tool by its bare name. */
    unregister(name: string): Promise<void>
  }
  /** Subscribe to a host event; the host reclaims listeners on deactivate. */
  on(event: string, handler: (...args: any[]) => void): void
  /** The validated config of this Creator only. */
  config: CreatorConfig
  /** Log with the Creator id attached by the host. */
  log(level: LogLevel, message: string, ...details: unknown[]): void
  /** Probe an optional host service; requires the `services` capability. */
  getService?<T = unknown>(name: string): T | undefined
}

/** What `activate` may return: a lifecycle handle, or nothing. */
export type CreatorActivation = CreatorHandle | void

export type ActivateFn = (
  ctx: CreatorContext,
  config: CreatorConfig,
) => CreatorActivation | Promise<CreatorActivation>
