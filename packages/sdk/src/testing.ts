/**
 * `@morning-start/dsh-factory-sdk/testing`
 *
 * In-memory helpers for testing a Creator without installing the factory: a
 * mock CreatorContext that applies the same namespace / capability / shared
 * rules as the real one, plus the manifest validator re-exported for CI use.
 */

import { isSharedKey, qualifyKey, sharedKeyName } from './contract/keys.js'
import type {
  CapabilityName,
  CreatorConfig,
  CreatorContext,
  CreatorManifest,
  CreatorToolDefinition,
  LogLevel,
} from './contract/types.js'
import { validateManifest } from './contract/validate.js'

export { validateManifest } from './contract/validate.js'
export type { ManifestValidation } from './contract/validate.js'

export interface MockLogEntry {
  readonly level: LogLevel
  readonly message: string
  readonly details: readonly unknown[]
}

export interface MockEventEntry {
  readonly event: string
  readonly handler: (...args: any[]) => void
}

/** Inspection surface of a mock context. */
export interface MockContextState {
  /** Registered tools, keyed by their qualified `<creatorId>.<name>`. */
  readonly tools: ReadonlyMap<string, CreatorToolDefinition>
  readonly logs: readonly MockLogEntry[]
  readonly events: readonly MockEventEntry[]
  readonly config: CreatorConfig
}

export interface MockContextOptions {
  /** Config to hand to the Creator; defaults to `{}`. */
  readonly config?: CreatorConfig
}

export interface MockContext extends CreatorContext {
  /** What the Creator registered / logged / subscribed during the test. */
  readonly mock: MockContextState
}

const TOOL_NAME_PATTERN = /^[A-Za-z0-9_-]+$/

/**
 * Build an in-memory CreatorContext for unit tests.
 *
 * Rules mirrored from the real context: tools are prefixed with the creator id,
 * resources keys are namespaced, `shared:` keys must be declared in
 * `manifest.shared`, and a capability used without being declared throws.
 * Unlike the real queue, `resources.read/write` run the callback immediately.
 */
export function createMockContext(manifest: CreatorManifest, options: MockContextOptions = {}): MockContext {
  const validation = validateManifest(manifest)
  if (!validation.ok) {
    throw new Error(`createMockContext: invalid manifest: ${validation.errors.join('; ')}`)
  }

  const creatorId = manifest.id
  const tools = new Map<string, CreatorToolDefinition>()
  const logs: MockLogEntry[] = []
  const events: MockEventEntry[] = []
  const config: CreatorConfig = Object.freeze({ ...(options.config ?? {}) })

  const declared = (capability: CapabilityName): boolean =>
    manifest.requires.includes(capability) || (manifest.optional ?? []).includes(capability)

  const requireCapability = (capability: CapabilityName): void => {
    if (!declared(capability)) {
      throw new Error(
        `creator "${creatorId}" uses ${capability} without declaring it in requires/optional`,
      )
    }
  }

  const assertShared = (key: string): void => {
    if (!isSharedKey(key)) return
    const name = sharedKeyName(key)
    if (name === undefined || !(manifest.shared ?? []).includes(name)) {
      throw new Error(
        `creator "${creatorId}" may not access shared resource "${key}" (declare it in manifest.shared)`,
      )
    }
  }

  const resources: CreatorContext['resources'] = {
    async read<T>(key: string, run: () => T | Promise<T>): Promise<T> {
      requireCapability('resources')
      qualifyKey(creatorId, key)
      assertShared(key)
      return await run()
    },
    async write<T>(key: string, run: () => T | Promise<T>): Promise<T> {
      requireCapability('resources')
      qualifyKey(creatorId, key)
      assertShared(key)
      return await run()
    },
  }

  const assertToolName = (name: unknown): string => {
    if (typeof name !== 'string' || !TOOL_NAME_PATTERN.test(name)) {
      throw new Error(
        `tool name "${String(name)}" must be a bare name (letters, digits, "_" or "-") without a namespace prefix`,
      )
    }
    return name
  }

  const toolApi: CreatorContext['tools'] = {
    async register(definition: CreatorToolDefinition): Promise<void> {
      requireCapability('tools')
      const name = assertToolName(definition?.name)
      const qualified = `${creatorId}.${name}`
      if (tools.has(qualified)) throw new Error(`tool "${qualified}" is already registered`)
      tools.set(qualified, { ...definition, name: qualified })
    },
    async unregister(name: string): Promise<void> {
      requireCapability('tools')
      const qualified = `${creatorId}.${assertToolName(name)}`
      if (!tools.delete(qualified)) throw new Error(`tool "${qualified}" is not registered`)
    },
  }

  const mock: MockContextState = {
    get tools() {
      return tools
    },
    get logs() {
      return logs
    },
    get events() {
      return events
    },
    get config() {
      return config
    },
  }

  return {
    creatorId,
    resources,
    tools: toolApi,
    on(event: string, handler: (...args: any[]) => void): void {
      requireCapability('events')
      if (typeof event !== 'string' || event.length === 0) throw new Error('event must be a non-empty string')
      if (typeof handler !== 'function') throw new Error('event handler must be a function')
      events.push({ event, handler })
    },
    config,
    log(level: LogLevel, message: string, ...details: unknown[]): void {
      logs.push({ level, message, details })
    },
    getService<T = unknown>(name: string): T | undefined {
      requireCapability('services')
      void name
      return undefined
    },
    mock,
  }
}

/** Input to {@link checkCreatorConformance}. */
export interface CreatorConformanceInput {
  readonly manifest: CreatorManifest
  readonly activate: (ctx: CreatorContext, config: CreatorConfig) => unknown
  readonly config?: CreatorConfig
}

/** What a conformance run observed, as data instead of a thrown error. */
export interface CreatorConformanceResult {
  readonly ok: boolean
  readonly problems: readonly string[]
  /** Qualified tool names registered by the Creator during `activate`. */
  readonly tools: readonly string[]
}

/**
 * Check a Creator module against the contract without a host.
 *
 * Runs `validateManifest`, activates the Creator on a mock context, verifies
 * the activation result is well-formed, and calls `deactivate` twice to check
 * it is idempotent (the contract requires that). Problems are returned as
 * data; deciding whether a non-empty list fails a build is the caller's call.
 */
export async function checkCreatorConformance(
  input: CreatorConformanceInput,
): Promise<CreatorConformanceResult> {
  const validation = validateManifest(input.manifest)
  if (!validation.ok) {
    return { ok: false, problems: [...validation.errors], tools: [] }
  }

  const ctx = createMockContext(input.manifest, { config: input.config ?? {} })
  let handle: unknown
  try {
    handle = await input.activate(ctx, ctx.config)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, problems: [`activate threw: ${message}`], tools: [...ctx.mock.tools.keys()] }
  }

  const problems: string[] = []
  if (handle !== undefined && handle !== null) {
    const candidate = handle as { deactivate?: unknown }
    if (typeof candidate.deactivate !== 'function') {
      problems.push('activate returned a value without a deactivate() function (return the handle or nothing)')
    } else {
      const deactivate = candidate.deactivate as () => void | Promise<void>
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          await deactivate.call(handle)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          problems.push(`deactivate #${attempt} threw: ${message}`)
        }
      }
    }
  }

  return { ok: problems.length === 0, problems, tools: [...ctx.mock.tools.keys()] }
}
