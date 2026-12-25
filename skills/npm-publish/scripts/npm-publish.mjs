#!/usr/bin/env node
/**
 * npm registry-side helper for the public `npm-publish` skill.
 *
 * The release mechanics live in `@morning-start/dsh-factory-sdk/common/*`; this
 * file only adds the agent-facing CLI: registry state, generic readiness,
 * first-publish bootstrap, and a thin `npm trust` wrapper with the registry
 * pinned. 2FA remains a human operation (see SKILL.md §4).
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  bumpVersion,
  inspectRelease,
  packRelease,
  publishRelease,
  verifyPublished,
} from '@morning-start/dsh-factory-sdk/common/release'

const DEFAULT_REGISTRY = 'https://registry.npmjs.org'
const BOOLEAN_FLAGS = new Set(['yes', 'dry-run', 'help'])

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

/** npm's npa escapedName: keep `@`, encode the scope separator as `%2f`. */
export function encodePackageName(name) {
  if (name.startsWith('@')) {
    return `@${encodeURIComponent(name.slice(1)).replace(/%2F/gi, '%2f')}`
  }
  return encodeURIComponent(name)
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

async function cmdFirstPublish(positional, flags) {
  const directory = positional[1]
  if (!directory) throw new Error('usage: first-publish <directory> --yes [--dry-run] [--tag <tag>] [--otp <code>]')
  const result = publishRelease(resolve(directory), {
    confirmed: flags.yes === true,
    dryRun: flags['dry-run'] === true,
    tag: typeof flags.tag === 'string' ? flags.tag : 'latest',
    access: typeof flags.access === 'string' ? flags.access : 'public',
    otp: typeof flags.otp === 'string' ? flags.otp : undefined,
    provenance: false,
  })
  if (result.output) console.log(result.output)
  console.log(`ok: ${result.ok} (${result.dryRun ? 'dry run' : 'published'})`)
  return result.ok ? 0 : 1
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

function shellQuote(value) {
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(value) ? value : `"${String(value).replace(/"/g, '\\"')}"`
}

export function buildTrustArgs({ mode, name, file, repo, id, registry = DEFAULT_REGISTRY }) {
  const args = ['trust']
  if (mode === 'plan' || mode === 'configure') {
    if (!name) throw new Error('trust needs a package name')
    if (!file) throw new Error('trust needs the workflow filename (for example release.yml)')
    args.push('github', name, '--file', file, '--allow-publish')
    if (repo) args.push('--repo', repo)
    if (mode === 'plan') args.push('--dry-run')
  } else if (mode === 'list') {
    if (!name) throw new Error('trust list needs a package name')
    args.push('list', name)
  } else if (mode === 'revoke') {
    if (!name) throw new Error('trust revoke needs a package name')
    if (!id) throw new Error('trust revoke needs --id=<id> from npm trust list')
    args.push('revoke', name, `--id=${id}`)
  } else {
    throw new Error(`unknown trust mode: ${mode}`)
  }
  args.push('--registry', registry)
  return args
}

function packageName(directory) {
  return JSON.parse(readFileSync(join(resolve(directory), 'package.json'), 'utf8')).name
}

async function cmdTrust(positional, flags) {
  const mode = positional[1]
  const target = positional[2]
  if (!mode || !target) throw new Error('usage: trust <plan|apply|list|revoke> <directory|name> ...')
  const registry = typeof flags.registry === 'string' ? flags.registry : DEFAULT_REGISTRY
  let name
  let cwd
  if (mode === 'plan' || mode === 'apply') {
    cwd = resolve(target)
    name = packageName(cwd)
  } else {
    name = target
  }
  const args = buildTrustArgs({
    mode: mode === 'apply' ? 'configure' : mode,
    name,
    file: typeof flags.file === 'string' ? flags.file : undefined,
    repo: typeof flags.repo === 'string' ? flags.repo : undefined,
    id: typeof flags.id === 'string' ? flags.id : undefined,
    registry,
  })
  const command = ['npm', ...args].map(shellQuote).join(' ')
  if (mode === 'plan') {
    const result = spawnSync(command, {
      cwd,
      encoding: 'utf8',
      shell: true,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    })
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
    if (output) console.log(output)
    return result.status ?? 1
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('note: npm trust needs an interactive terminal for 2FA; non-TTY gets EOTP. See SKILL.md §4 for the manual registry flow.')
  }
  const result = spawnSync(command, {
    cwd,
    stdio: 'inherit',
    shell: true,
  })
  return result.status ?? 1
}

function usage() {
  console.log(`npm-publish skill helper

  node scripts/npm-publish.mjs state <name> [version]
  node scripts/npm-publish.mjs check <directory> [--require <file>]...
  node scripts/npm-publish.mjs version <directory> [patch|minor|major|x.y.z]
  node scripts/npm-publish.mjs pack <directory> [--out <directory>]
  node scripts/npm-publish.mjs first-publish <directory> --yes [--dry-run] [--tag <tag>] [--otp <code>]
  node scripts/npm-publish.mjs verify <name> <version> [--tag latest] [--attempts 20] [--interval-ms 15000]
  node scripts/npm-publish.mjs trust plan <directory> --file <workflow.yml> [--repo owner/repo]
  node scripts/npm-publish.mjs trust apply <directory> --file <workflow.yml> [--repo owner/repo]
  node scripts/npm-publish.mjs trust list <name>
  node scripts/npm-publish.mjs trust revoke <name> --id=<id>

All subcommands accept --registry <url> (default ${DEFAULT_REGISTRY}).`)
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
      case 'state':
        return await cmdState(positional, flags)
      case 'check':
        return await cmdCheck(positional, flags)
      case 'version':
        return await cmdVersion(positional, flags)
      case 'pack':
        return await cmdPack(positional, flags)
      case 'first-publish':
        return await cmdFirstPublish(positional, flags)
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
