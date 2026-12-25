#!/usr/bin/env node
/**
 * npm registry-side helper for the public `npm-publish` skill.
 *
 * The release mechanics and the npm account flows live in
 * `@morning-start/dsh-factory-sdk/common/*`; this file only adds the
 * agent-facing CLI: web login, registry state, generic readiness, first-release
 * bootstrap (publish + trusted publisher) and trusted-publisher management. The human still opens the
 * authorization URL; the script owns the registry requests and polling.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildGithubTrustBody,
  configureNpmTrust,
  encodePackageName,
  githubRepositoryFromManifest,
  listNpmTrust,
  npmLogin,
  readNpmToken,
  revokeNpmTrust,
} from '@morning-start/dsh-factory-sdk/common/npm-account'
import {
  bumpVersion,
  inspectRelease,
  packRelease,
  publishRelease,
  verifyPublished,
} from '@morning-start/dsh-factory-sdk/common/release'

export { encodePackageName }

const DEFAULT_REGISTRY = 'https://registry.npmjs.org'
const BOOLEAN_FLAGS = new Set(['yes', 'dry-run', 'help', 'no-save', 'stage-only', 'allow-stage-publish'])

export function parseArgs(argv) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--')) {
      positional.push(token)
      continue
    }
    const raw = token.slice(2)
    const equals = raw.indexOf('=')
    let key
    let value
    if (equals >= 0) {
      key = raw.slice(0, equals)
      value = raw.slice(equals + 1)
    } else {
      key = raw
      if (BOOLEAN_FLAGS.has(key)) {
        value = true
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        value = argv[i + 1]
        i += 1
      } else {
        value = true
      }
    }
    if (key === 'require') {
      flags.require = [...(flags.require ?? []), value]
    } else {
      flags[key] = value
    }
  }
  return { positional, flags }
}

export function classifyRegistryState({ rootStatus, versionStatus, version }) {
  if (version === undefined) {
    if (rootStatus === 200) return 'published'
    if (rootStatus === 404) return 'absent'
    return 'unknown'
  }
  if (rootStatus === 404 && versionStatus === 404) return 'absent'
  if (rootStatus === 404 && versionStatus === 200) return 'copy-lag'
  if (rootStatus === 200 && versionStatus === 200) return 'published'
  if (rootStatus === 200 && versionStatus === 404) return 'version-not-published'
  return 'unknown'
}

async function requestJson(url, fetchImpl = fetch, timeoutMs = 10_000) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) })
  let body
  try {
    body = await response.json()
  } catch {
    body = undefined
  }
  return { status: response.status, ok: response.ok, body }
}

export async function fetchRegistryState(name, version, options = {}) {
  const registry = (options.registry ?? DEFAULT_REGISTRY).replace(/\/$/, '')
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 10_000
  const base = `${registry}/${encodePackageName(name)}`
  const root = await requestJson(base, fetchImpl, timeoutMs)
  let versionDoc
  if (version !== undefined) {
    versionDoc = await requestJson(`${base}/${encodeURIComponent(version)}`, fetchImpl, timeoutMs)
  }
  return {
    name,
    version,
    registry,
    rootStatus: root.status,
    versionStatus: versionDoc?.status,
    state: classifyRegistryState({
      rootStatus: root.status,
      versionStatus: versionDoc?.status,
      version,
    }),
    latest: root.body?.['dist-tags']?.latest,
    npmUser: versionDoc?.body?._npmUser,
    attestations: versionDoc?.body?.dist?.attestations !== undefined,
  }
}

const STATE_TEXT = {
  absent: 'the package name is not on npm yet (first publish must be local)',
  'copy-lag': 'the version is published but the root document is still 404 (wait; do not republish)',
  published: 'the version is published',
  'version-not-published': 'the package exists, but this version is not published',
  unknown: 'registry answered an unexpected status; inspect the status lines below',
}

async function cmdState(positional, flags) {
  const name = positional[1]
  const version = positional[2]
  if (!name) throw new Error('usage: state <name> [version]')
  const result = await fetchRegistryState(name, version, {
    registry: typeof flags.registry === 'string' ? flags.registry : undefined,
  })
  console.log(`state: ${result.state}`)
  console.log(`detail: ${STATE_TEXT[result.state]}`)
  console.log(`name: ${result.name}`)
  if (result.version !== undefined) console.log(`version: ${result.version}`)
  console.log(`root: ${result.rootStatus}`)
  if (result.versionStatus !== undefined) console.log(`version-endpoint: ${result.versionStatus}`)
  if (result.latest !== undefined) console.log(`latest: ${result.latest}`)
  if (result.npmUser !== undefined) console.log(`npm-user: ${JSON.stringify(result.npmUser)}`)
  console.log(`attestations: ${result.attestations ? 'present' : 'absent-or-unchecked'}`)
  return 0
}

async function cmdCheck(positional, flags) {
  const directory = positional[1]
  if (!directory) throw new Error('usage: check <directory> [--require <file>]...')
  const options = {}
  if (Array.isArray(flags.require)) options.requiredFiles = flags.require
  const report = await inspectRelease(resolve(directory), options)
  console.log(`ok: ${report.ok} (pass ${report.summary.pass}, warn ${report.summary.warn}, fail ${report.summary.fail})`)
  for (const check of report.checks) {
    const mark = check.status === 'pass' ? '✓' : check.status === 'warn' ? '!' : '✗'
    console.log(`${mark} [${check.status}] ${check.id}: ${check.message}`)
  }
  return report.ok ? 0 : 1
}

async function cmdVersion(positional) {
  const directory = positional[1]
  const target = positional[2] ?? 'patch'
  if (!directory) throw new Error('usage: version <directory> [patch|minor|major|x.y.z]')
  const options = ['patch', 'minor', 'major'].includes(target) ? { part: target } : { version: target }
  const result = bumpVersion(resolve(directory), options)
  console.log(`version: ${result.previous} -> ${result.version}`)
  for (const step of result.steps) console.log(step)
  return 0
}

async function cmdPack(positional, flags) {
  const directory = positional[1]
  if (!directory) throw new Error('usage: pack <directory> [--out <directory>]')
  const out = typeof flags.out === 'string'
    ? resolve(flags.out)
    : join(resolve(directory), 'tmp', 'release')
  const result = packRelease(resolve(directory), out)
  console.log(`tarball: ${result.tarball}`)
  return 0
}

function printAuthUrl(url) {
  console.log(`auth-url: ${url}`)
  console.log('waiting for browser authorization... (run this command in a background job from an agent so the URL can be read while it waits)')
}

async function cmdLogin(positional, flags) {
  const registry = typeof flags.registry === 'string' ? flags.registry : DEFAULT_REGISTRY
  const result = await npmLogin({
    registry,
    onAuthUrl: printAuthUrl,
    save: flags['no-save'] !== true,
    npmrcPath: typeof flags.npmrc === 'string' ? flags.npmrc : undefined,
    pollIntervalMs: 3_000,
    timeoutMs: 300_000,
  })
  console.log(`logged-in: ${result.savedTo ? `token saved to ${result.savedTo}` : 'token not saved (--no-save)'}`)
  return 0
}

function runFirstPublish(directory, flags) {
  const registry = typeof flags.registry === 'string' ? flags.registry : DEFAULT_REGISTRY
  const dryRun = flags['dry-run'] === true
  if (!dryRun && readNpmToken({ registry }) === undefined) {
    throw new Error('no npm token found; run "login" first or set NODE_AUTH_TOKEN')
  }
  const tarball = typeof flags.tarball === 'string' ? resolve(flags.tarball) : undefined
  if (tarball !== undefined && !existsSync(tarball)) throw new Error(`tarball not found: ${tarball}`)
  const publisher = tarball === undefined
    ? undefined
    : { kind: 'npm', command: `npm publish "${tarball}"` }
  const preload = fileURLToPath(new URL('./npm-tty.cjs', import.meta.url)).replace(/\\/g, '/')
  const result = publishRelease(resolve(directory), {
    publisher,
    confirmed: flags.yes === true,
    dryRun,
    tag: typeof flags.tag === 'string' ? flags.tag : 'latest',
    access: typeof flags.access === 'string' ? flags.access : 'public',
    otp: typeof flags.otp === 'string' ? flags.otp : undefined,
    registry,
    provenance: false,
    interactive: !dryRun,
    nodeOptions: dryRun ? undefined : `--require "${preload}"`,
    env: dryRun ? undefined : { npm_config_browser: 'false', npm_config_registry: registry },
  })
  return result
}

async function cmdFirstRelease(positional, flags) {
  const directory = positional[1]
  if (!directory) {
    throw new Error('usage: first-release <directory> --yes --file <workflow.yml> [--repo owner/repo] [--dry-run] [--tarball <path>]')
  }
  // Validate both halves before the irreversible npm publish. A missing repo or
  // workflow must not leave a published package without the trust it needs.
  const trustOptions = trustPlanOptions(directory, flags)
  const trustBody = buildGithubTrustBody(trustOptions)
  const result = runFirstPublish(directory, flags)
  if (result.output) console.log(result.output)
  console.log(`publish: ok=${result.ok} (${result.dryRun ? 'dry run' : 'published'})`)
  if (!result.ok) return 1
  if (result.dryRun) {
    console.log(`trust-plan: ${trustOptions.packageName}`)
    console.log(JSON.stringify(trustBody, null, 2))
    console.log('trust: skipped in dry run')
    return 0
  }

  const registry = typeof flags.registry === 'string' ? flags.registry : DEFAULT_REGISTRY
  const token = readNpmToken({ registry })
  if (token === undefined) throw new Error('no npm token found; run "login" first or set NODE_AUTH_TOKEN')
  const trust = await configureNpmTrust({
    ...trustOptions,
    registry,
    onAuthUrl: printAuthUrl,
    pollIntervalMs: 3_000,
    timeoutMs: 300_000,
    token,
    otp: typeof flags.otp === 'string' ? flags.otp : undefined,
  })
  console.log(`trust-configured: ${trustOptions.packageName}`)
  console.log(JSON.stringify(trust, null, 2))
  return 0
}

async function cmdVerify(positional, flags) {
  const name = positional[1]
  const version = positional[2]
  if (!name || !version) throw new Error('usage: verify <name> <version> [--tag latest] [--attempts 20] [--interval-ms 15000]')
  const registry = typeof flags.registry === 'string' ? flags.registry : DEFAULT_REGISTRY
  const tag = typeof flags.tag === 'string' ? flags.tag : 'latest'
  const attempts = Number(flags.attempts ?? 1)
  const intervalMs = Number(flags['interval-ms'] ?? 15_000)
  const result = await verifyPublished(name, version, {
    registry,
    tag,
    attempts: Number.isFinite(attempts) && attempts > 0 ? attempts : 1,
    intervalMs: Number.isFinite(intervalMs) && intervalMs >= 0 ? intervalMs : 15_000,
  })
  console.log(`verify: ${result.ok ? 'ok' : 'fail'}`)
  for (const finding of result.findings) {
    console.log(`${finding.status === 'pass' ? '✓' : '✗'} [${finding.status}] ${finding.id}: ${finding.message}`)
  }
  try {
    const metadata = await fetchRegistryState(name, version, { registry })
    if (metadata.npmUser !== undefined) console.log(`npm-user: ${JSON.stringify(metadata.npmUser)}`)
    console.log(`attestations: ${metadata.attestations ? 'present' : 'absent'}`)
  } catch (error) {
    console.error(`note: could not read version metadata for npm-user/attestations: ${error.message}`)
  }
  return result.ok ? 0 : 1
}

function flagTrue(flags, key) {
  return flags[key] === true || flags[key] === 'true'
}

function trustPlanOptions(directory, flags) {
  const manifest = JSON.parse(readFileSync(join(resolve(directory), 'package.json'), 'utf8'))
  const repository = typeof flags.repo === 'string'
    ? flags.repo
    : githubRepositoryFromManifest(manifest)
  if (repository === undefined) {
    throw new Error('repository is not in package.json; pass --repo owner/repo')
  }
  const workflow = typeof flags.file === 'string' ? flags.file : undefined
  if (workflow === undefined) throw new Error('trust needs --file <workflow.yml>')
  const stageOnly = flagTrue(flags, 'stage-only')
  const allowStagePublish = stageOnly || flagTrue(flags, 'allow-stage-publish')
  return {
    packageName: manifest.name,
    repository,
    workflow,
    environment: typeof flags.environment === 'string' ? flags.environment : undefined,
    allowPublish: !stageOnly,
    allowStagePublish,
  }
}

async function cmdTrust(positional, flags) {
  const mode = positional[1]
  const target = positional[2]
  if (!mode || !target) throw new Error('usage: trust <plan|apply|list|revoke> <directory|name> ...')
  const registry = typeof flags.registry === 'string' ? flags.registry : DEFAULT_REGISTRY
  const auth = {
    registry,
    onAuthUrl: printAuthUrl,
    pollIntervalMs: 3_000,
    timeoutMs: 300_000,
  }

  if (mode === 'plan' || mode === 'apply') {
    const options = trustPlanOptions(target, flags)
    const body = buildGithubTrustBody(options)
    if (mode === 'plan') {
      console.log(`trust-plan: ${options.packageName}`)
      console.log(JSON.stringify(body, null, 2))
      return 0
    }
    const token = readNpmToken({ registry })
    if (token === undefined) throw new Error('no npm token found; run "login" first or set NODE_AUTH_TOKEN')
    const result = await configureNpmTrust({
      ...options,
      ...auth,
      token,
      otp: typeof flags.otp === 'string' ? flags.otp : undefined,
    })
    console.log(`trust-configured: ${options.packageName}`)
    console.log(JSON.stringify(result, null, 2))
    return 0
  }

  if (mode === 'list' || mode === 'revoke') {
    const token = readNpmToken({ registry })
    if (token === undefined) throw new Error('no npm token found; run "login" first or set NODE_AUTH_TOKEN')
    if (mode === 'list') {
      const result = await listNpmTrust({ packageName: target, ...auth, token })
      console.log(JSON.stringify(result, null, 2))
      return 0
    }
    const id = typeof flags.id === 'string' ? flags.id : undefined
    if (id === undefined) throw new Error('trust revoke needs --id=<id> from trust list')
    const result = await revokeNpmTrust({ packageName: target, id, ...auth, token })
    console.log(`trust-revoked: ${target} (${id})`)
    if (result !== undefined) console.log(JSON.stringify(result, null, 2))
    return 0
  }

  throw new Error(`unknown trust mode: ${mode}`)
}

function usage() {
  console.log(`npm-publish skill helper

  node scripts/npm-publish.mjs login [--no-save] [--npmrc <path>]
  node scripts/npm-publish.mjs state <name> [version]
  node scripts/npm-publish.mjs check <directory> [--require <file>]...
  node scripts/npm-publish.mjs version <directory> [patch|minor|major|x.y.z]
  node scripts/npm-publish.mjs pack <directory> [--out <directory>]
  node scripts/npm-publish.mjs first-release <directory> --yes --file <workflow.yml> [--repo owner/repo] [--dry-run] [--tag <tag>] [--otp <code>] [--tarball <path>]
  node scripts/npm-publish.mjs verify <name> <version> [--tag latest] [--attempts 20] [--interval-ms 15000]
  node scripts/npm-publish.mjs trust plan <directory> --file <workflow.yml> [--repo owner/repo] [--allow-stage-publish] [--stage-only]
  node scripts/npm-publish.mjs trust apply <directory> --file <workflow.yml> [--repo owner/repo] [--allow-stage-publish] [--stage-only]
  node scripts/npm-publish.mjs trust list <name>
  node scripts/npm-publish.mjs trust revoke <name> --id=<id>

All subcommands accept --registry <url> (default ${DEFAULT_REGISTRY}).
Long-running login / first-release / trust commands may print auth-url: and keep polling;
run them as background jobs when a human needs to open the URL.`)
}

export async function main(argv = process.argv.slice(2)) {
  const { positional, flags } = parseArgs(argv)
  const command = positional[0]
  if (!command || flags.help === true) {
    usage()
    return command ? 0 : 2
  }
  try {
    switch (command) {
      case 'login':
        return await cmdLogin(positional, flags)
      case 'state':
        return await cmdState(positional, flags)
      case 'check':
        return await cmdCheck(positional, flags)
      case 'version':
        return await cmdVersion(positional, flags)
      case 'pack':
        return await cmdPack(positional, flags)
      case 'first-release':
        return await cmdFirstRelease(positional, flags)
      case 'verify':
        return await cmdVerify(positional, flags)
      case 'trust':
        return await cmdTrust(positional, flags)
      default:
        throw new Error(`unknown command: ${command}`)
    }
  } catch (error) {
    console.error(`error: ${error.message}`)
    return 2
  }
}

const invokedDirectly = process.argv[1] !== undefined
  && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))

if (invokedDirectly) {
  main().then((code) => {
    process.exitCode = code
  })
}
