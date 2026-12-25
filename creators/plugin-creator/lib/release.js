/**
 * DSH-side release workflow.
 *
 * The npm mechanics live in the common capability layer (`common/release.js`);
 * this module adds what only a DSH package has:
 *
 * - readiness checks for `dsh.bundle.patch` and the running DSH compatibility
 *   (`engines.dsh` / `@deepseek-ai/dsh`);
 * - the DSH runtime's bundled pnpm as a fallback publisher;
 * - `rehearseRelease`, which installs the packed tarball into a DSH sandbox and
 *   reads the composed config back.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  inspectRelease as inspectCommonRelease,
  packRelease,
  parseVersion,
  publishRelease as publishCommonRelease,
  resolvePublisher as resolveCommonPublisher,
  satisfies,
} from '@morning-start/dsh-factory-sdk/common/release'
import { Sandboxes } from './sandbox.js'

export {
  bumpVersion,
  createGithubRelease,
  packRelease,
  packSurface,
  parseVersion,
  satisfies,
  verifyPublished,
} from '@morning-start/dsh-factory-sdk/common/release'

/** The running DSH version, or undefined when it cannot be determined. */
export function dshVersion(launcher = process.platform === 'win32' ? 'dsh.cmd' : 'dsh') {
  const result = spawnSync(`${launcher} --version`, { encoding: 'utf8', shell: true, windowsHide: true })
  if (result.status !== 0 || typeof result.stdout !== 'string') return undefined
  const line = result.stdout.trim().split(/\r?\n/)[0].trim()
  return parseVersion(line) === undefined ? undefined : line
}

/**
 * The publisher available on this machine: npm when it is installed, otherwise
 * the pnpm that ships inside the DSH runtime (which many DSH installs carry
 * instead of npm).
 */
export function resolvePublisher(options = {}) {
  const env = options.env ?? process.env
  const roots = [env.DSH_PRIMARY_RUNTIME, join(homedir(), '.dsh', 'dsh-runtimes', 'dsh-primary-runtime')]
    .filter(candidate => typeof candidate === 'string' && candidate.length > 0)
  const pnpmPaths = [
    ...roots.map(root => join(root, 'dependencies', 'pnpm', 'bin', 'pnpm.mjs')),
    ...(options.pnpmPaths ?? []),
  ]
  return resolveCommonPublisher({ ...options, pnpmPaths })
}

/**
 * Release readiness for a DSH package directory: the generic npm checks plus
 * the bundle patch and running-DSH compatibility checks.
 * @returns {Promise<{ok: boolean, target: string, summary: object, checks: object[], package: object}>}
 */
export async function inspectRelease(directory, options = {}) {
  return inspectCommonRelease(directory, {
    ...options,
    requiredFiles: options.requiredFiles ?? ['package.json', 'README.md', 'icon.svg'],
    extraChecks: async ({ manifest, target, add, options: resolvedOptions }) => {
      const patch = manifest.dsh?.bundle?.patch
      add('release:patch', typeof patch === 'string' && existsSync(join(target, patch)),
        `dsh.bundle.patch points at an existing file${typeof patch === 'string' ? ` (${patch})` : ''}`)

      const engine = manifest.engines?.dsh
      const peer = manifest.peerDependencies?.['@deepseek-ai/dsh'] ?? manifest.dependencies?.['@deepseek-ai/dsh']
      const running = resolvedOptions.dshVersion ?? dshVersion(resolvedOptions.launcher)
      const requirement = engine ?? peer
      if (requirement === undefined) {
        add('release:compatibility', false,
          'no engines.dsh and no @deepseek-ai/dsh dependency: DSH cannot check compatibility, so a version mismatch will only show up at install time',
          'warn')
      } else if (running === undefined) {
        add('release:compatibility', false, `requires ${requirement}, but the running DSH version is unknown (run \`dsh --version\`)`, 'warn')
      } else {
        add('release:compatibility', satisfies(running, requirement),
          `requires ${requirement}; running ${running}`)
      }
    },
  })
}

/** Publish using the common mechanics, with the DSH runtime's pnpm as fallback. */
export function publishRelease(directory, options = {}) {
  return publishCommonRelease(directory, { resolvePublisher, ...options })
}

/**
 * Install the packed tarball into a sandbox and read the composed config back.
 *
 * This is the only check that answers "will it actually install and activate".
 * The sandbox is reused, so a second rehearsal is cheap.
 */
export async function rehearseRelease(directory, options = {}) {
  const projectRoot = resolve(options.project ?? directory)
  const name = options.sandbox ?? 'rollback'
  const sandboxes = new Sandboxes(projectRoot)
  const steps = []

  const registry = sandboxes.read()
  if (registry.sandboxes[name] === undefined) {
    const created = await sandboxes.create(name, { plugin: directory })
    steps.push({ step: 'sandbox', detail: `created ${name} (port ${created.port}, profile ${created.profile})` })
  } else {
    steps.push({ step: 'sandbox', detail: `reusing ${name}` })
  }
  const entry = sandboxes.read().sandboxes[name]

  const packed = packRelease(directory, join(projectRoot, 'tmp', 'release'))
  steps.push({ step: 'pack', detail: packed.tarball })

  sandboxes.runDsh(['plugin', '--profile', entry.profile, 'add', packed.tarball], entry.home)
  steps.push({ step: 'install', detail: `dsh plugin add ${packed.tarball}` })

  const config = sandboxes.runDsh(['--profile', entry.profile, '--dump-config'], entry.home)
  const name_ = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')).name
  const present = config.includes(name_)
  const broken = /did not activate/.exec(config)
  steps.push({ step: 'verify', detail: present ? `${name_} appears in the composed config` : `${name_} is absent from the composed config` })
  if (broken !== null) steps.push({ step: 'verify', detail: `activation failed: ${broken[0]}` })

  return {
    ok: present && broken === null,
    sandbox: name,
    tarball: packed.tarball,
    steps,
    rollback: `dsh plugin --profile ${entry.profile} remove ${name_}`,
    publish: `npm publish ${packed.tarball}`,
  }
}
