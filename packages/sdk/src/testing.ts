/**
 * `@morning-start/dsh-factory-sdk/testing`
 *
 * In-memory helpers for testing a Creator without installing the factory: a
 * mock CreatorContext that applies the same namespace / capability / shared
 * rules as the real one, plus the manifest validator re-exported for CI use.
 */

import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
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

/** Result of checking a packaged Creator; `applicable` is false for a plain bundle. */
export interface CreatorPackageConformanceResult extends CreatorConformanceResult {
  readonly applicable: boolean
  /** The exported module (relative to the package) that supplied manifest + activateCreator. */
  readonly entry?: string
}

interface PackageJsonShape {
  readonly exports?: unknown
  readonly main?: string
  readonly dependencies?: Record<string, string>
  readonly peerDependencies?: Record<string, string>
}

function collectModuleTargets(value: unknown, into: string[]): void {
  if (typeof value === 'string') {
    if (/\.(?:m?js|cjs)$/.test(value)) into.push(value)
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const nested of Object.values(value as Record<string, unknown>)) collectModuleTargets(nested, into)
  }
}

/**
 * Import a packaged Creator and run {@link checkCreatorConformance} on it.
 *
 * Only packages that declare `@morning-start/dsh-factory-sdk` are considered.
 * Every module target in `exports` (plus `main`) is scanned cheaply first: a
 * module is imported only when its text mentions both `manifest` and
 * `activateCreator`, so a plain DSH plugin entry is never executed merely to
 * discover it is not a Creator. A Creator module is one that exports an object
 * `manifest` and a function `activateCreator`.
 *
 * Returns `{ applicable: false, ok: true, problems: [], tools: [] }` for a
 * package that does not look like a Creator at all.
 */
export async function checkCreatorPackage(directory: string): Promise<CreatorPackageConformanceResult> {
  const root = resolve(directory)
  let pkg: PackageJsonShape
  try {
    pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as PackageJsonShape
  } catch {
    return { applicable: false, ok: true, problems: [], tools: [] }
  }
  const deps: Record<string, string | undefined> = { ...pkg.dependencies, ...pkg.peerDependencies }
  if (typeof deps['@morning-start/dsh-factory-sdk'] !== 'string') {
    return { applicable: false, ok: true, problems: [], tools: [] }
  }

  const targets: string[] = []
  collectModuleTargets(pkg.exports, targets)
  if (typeof pkg.main === 'string') targets.push(pkg.main)

  const loadProblems: string[] = []
  for (const target of new Set(targets)) {
    const full = resolve(root, target)
    const relToRoot = relative(root, full)
    if (relToRoot === '' || relToRoot.startsWith('..') || isAbsolute(relToRoot)) continue
    if (!existsSync(full)) continue
    let text: string
    try {
      text = readFileSync(full, 'utf8')
    } catch {
      continue
    }
    if (!/\bmanifest\b/.test(text) || !/\bactivateCreator\b/.test(text)) continue
    let loaded: Record<string, unknown>
    try {
      loaded = (await import(pathToFileURL(full).href)) as Record<string, unknown>
    } catch (error) {
      loadProblems.push(`${target}: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    if (loaded.manifest !== undefined && typeof loaded.activateCreator === 'function') {
      const result = await checkCreatorConformance({
        manifest: loaded.manifest as CreatorManifest,
        activate: loaded.activateCreator as (ctx: CreatorContext, config: CreatorConfig) => unknown,
      })
      return { ...result, applicable: true, entry: relToRoot.split('\\').join('/') }
    }
  }

  if (loadProblems.length > 0) {
    return { applicable: true, ok: false, problems: loadProblems, tools: [] }
  }
  return { applicable: false, ok: true, problems: [], tools: [] }
}
