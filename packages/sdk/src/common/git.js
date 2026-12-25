/**
 * Git remote helpers shared by repository setup and market entries.
 *
 * Every shell call takes an injectable runner so tests never touch git or the
 * network.
 */

import { spawnSync } from 'node:child_process'

/** The default runner: a shell command in a directory. */
export function run(command, directory) {
  return spawnSync(command, {
    cwd: directory,
    encoding: 'utf8',
    shell: true,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  })
}

/** `owner/repo` from the git remote, normalising ssh and https forms; undefined without a GitHub origin. */
export function readRemote(directory, exec = run) {
  const result = exec('git remote get-url origin', directory)
  if (result.status !== 0) return undefined
  const url = `${result.stdout ?? ''}`.trim()
  const match = /github\.com[:/]([^/]+)\/([^/\s]+?)(?:\.git)?$/.exec(url)
  return match === null ? undefined : `${match[1]}/${match[2]}`
}
