/**
 * npm account-side operations shared across package classes.
 *
 * The registry exposes web login and web 2FA as two small polling flows:
 *
 *   POST /-/v1/login             -> { loginUrl, doneUrl }
 *   POST /-/package/:pkg/trust   -> 401 { authUrl, doneUrl } (2FA challenge)
 *   GET  doneUrl                 -> 202 while waiting, 200 { token }
 *
 * Implementing those flows here means callers do not have to run npm's
 * interactive CLI under a fake TTY: a human still opens the URL, but the
 * process that waits for the approval can be any Node process. Fetch, sleep,
 * URL delivery and the terminal/filesystem paths are all injectable so the
 * module can be tested without touching the network or ~/.npmrc.
 */

import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const DEFAULT_NPM_REGISTRY = 'https://registry.npmjs.org'

/** npm's npa escapedName: keep `@`, encode the scope separator as `%2f`. */
export function encodePackageName(name) {
  if (typeof name !== 'string' || name.length === 0) throw new Error('npm package name must be a non-empty string')
  if (name.startsWith('@')) return `@${encodeURIComponent(name.slice(1)).replace(/%2F/gi, '%2f')}`
  return encodeURIComponent(name)
}

function registryBase(registry = DEFAULT_NPM_REGISTRY) {
  return String(registry).replace(/\/+$/, '')
}

function authKey(registry) {
  const url = new URL(`${registryBase(registry)}/`)
  const pathname = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`
  return `//${url.host}${pathname === '/' ? '/' : pathname}:_authToken`
}

export function defaultNpmrcPath(env = process.env) {
  return env.NPM_CONFIG_USERCONFIG || join(homedir(), '.npmrc')
}

function stripQuotes(value) {
  const text = String(value).trim()
  if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
    return text.slice(1, -1)
  }
  return text
}

/**
 * Read a token from NODE_AUTH_TOKEN / NPM_TOKEN, then the npmrc auth entry for
 * the target registry. The caller may inject env/npmrcPath for isolated tests.
 */
export function readNpmToken(options = {}) {
  const env = options.env ?? process.env
  const registry = options.registry ?? DEFAULT_NPM_REGISTRY
  if (typeof env.NODE_AUTH_TOKEN === 'string' && env.NODE_AUTH_TOKEN.length > 0) return env.NODE_AUTH_TOKEN
  if (typeof env.NPM_TOKEN === 'string' && env.NPM_TOKEN.length > 0) return env.NPM_TOKEN
  const path = options.npmrcPath ?? defaultNpmrcPath(env)
  if (!existsSync(path)) return undefined
  const target = authKey(registry)
  const lines = readFileSync(path, 'utf8').split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith('#') || trimmed.startsWith(';')) continue
    const equals = trimmed.indexOf('=')
    if (equals <= 0) continue
    const key = trimmed.slice(0, equals).trim()
    if (key !== target && key !== '_authToken') continue
    const value = stripQuotes(trimmed.slice(equals + 1))
    if (value.length > 0) return value
  }
  return undefined
}

/**
 * Persist the token the same way `npm login` does: one registry-scoped
 * `_authToken` entry in the user npmrc, preserving every other line.
 */
export function writeNpmToken(options = {}) {
  if (typeof options.token !== 'string' || options.token.length === 0) throw new Error('writeNpmToken needs a token')
  if (/[\r\n]/.test(options.token)) throw new Error('writeNpmToken: a token cannot contain a newline')
  const registry = options.registry ?? DEFAULT_NPM_REGISTRY
  const env = options.env ?? process.env
  const path = options.npmrcPath ?? defaultNpmrcPath(env)
  const key = authKey(registry)
  const original = existsSync(path) ? readFileSync(path, 'utf8') : ''
  const lines = original.length === 0 ? [] : original.split(/\r?\n/)
  let replaced = false
  const next = []
  for (const line of lines) {
    const trimmed = line.trim()
    const equals = trimmed.indexOf('=')
    const lineKey = equals > 0 ? trimmed.slice(0, equals).trim() : undefined
    if (!replaced && lineKey === key) {
      next.push(`${key}=${options.token}`)
      replaced = true
    } else {
      next.push(line)
    }
  }
  if (!replaced) {
    if (next.length > 0 && next[next.length - 1] === '') next.pop()
    next.push(`${key}=${options.token}`)
  }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${next.join('\n').replace(/\n+$/, '')}\n`, 'utf8')
  try {
    chmodSync(path, 0o600)
  } catch {
    // Windows does not implement POSIX permissions; the write already succeeded.
  }
  return path
}

function errorText(body) {
  if (body === undefined || body === null) return ''
  if (typeof body === 'string') return body
  if (typeof body.error === 'string') return body.error
  if (typeof body.message === 'string') return body.message
  return JSON.stringify(body)
}

function registryError(status, body) {
  const error = new Error(`npm registry answered ${status}${errorText(body) ? `: ${errorText(body)}` : ''}`)
  error.status = status
  error.body = body
  return error
}

async function requestJson(fetchImpl, url, init = {}, timeoutMs = 30_000) {
  const response = await fetchImpl(url, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(timeoutMs),
  })
  let body
  try {
    body = await response.json()
  } catch {
    body = undefined
  }
  return { response, status: response.status, ok: response.ok, body }
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Poll a web-auth `doneUrl` until the human approves the URL in a browser.
 * 202 means keep waiting, 200 carries the token (session token or OTP ticket).
 */
export async function waitForWebAuth(options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch
  const sleep = options.sleep ?? defaultSleep
  const intervalMs = options.intervalMs ?? 5_000
  const timeoutMs = options.timeoutMs ?? 300_000
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (options.signal?.aborted) throw new Error('npm web authorization was cancelled')
    const remaining = Math.max(1, deadline - Date.now())
    const { status, body, response } = await requestJson(fetchImpl, options.doneUrl, {
      headers: { accept: 'application/json' },
      signal: options.signal,
    }, Math.min(30_000, remaining))
    if (status === 200) {
      if (typeof body?.token !== 'string' || body.token.length === 0) {
        throw new Error('npm web authorization returned 200 without a token')
      }
      return body.token
    }
    if (status === 202) {
      const retryAfter = Number(response.headers?.get?.('retry-after') ?? 0)
      const delay = retryAfter > 0 ? retryAfter * 1000 : intervalMs
      if (Date.now() + delay > deadline) throw new Error(`npm web authorization timed out after ${timeoutMs}ms`)
      await sleep(delay)
      continue
    }
    throw registryError(status, body)
  }
}

function webHeaders(command, extra = {}) {
  return {
    accept: 'application/json',
    'content-type': 'application/json',
    'npm-auth-type': 'web',
    'npm-command': command,
    'npm-session': randomUUID(),
    ...extra,
  }
}

/**
 * Start npm's web login and wait for `onAuthUrl(loginUrl)`'s human to approve.
 * Nothing here runs the npm CLI, so it works when stdin/stdout are pipes.
 */
export async function npmWebLogin(options = {}) {
  if (typeof options.onAuthUrl !== 'function') {
    throw new Error('npmWebLogin needs onAuthUrl(url) so a human can complete the login')
  }
  const registry = registryBase(options.registry)
  const fetchImpl = options.fetchImpl ?? fetch
  const created = options.create === true
  const result = await requestJson(fetchImpl, `${registry}/-/v1/login`, {
    method: 'POST',
    headers: webHeaders(created ? 'adduser' : 'login'),
    body: JSON.stringify(created ? { create: true } : {}),
  }, options.requestTimeoutMs ?? 30_000)
  if (!result.ok) throw registryError(result.status, result.body)
  const { loginUrl, doneUrl } = result.body ?? {}
  if (typeof loginUrl !== 'string' || typeof doneUrl !== 'string') {
    throw new Error('npm web login response did not include loginUrl and doneUrl')
  }
  await options.onAuthUrl(loginUrl)
  const token = await waitForWebAuth({
    doneUrl,
    fetchImpl,
    sleep: options.sleep,
    intervalMs: options.pollIntervalMs,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
  })
  return { token, loginUrl, doneUrl }
}

/** Web login plus persistence of the returned session token in npmrc. */
export async function npmLogin(options = {}) {
  const result = await npmWebLogin(options)
  if (options.save === false) return result
  const savedTo = writeNpmToken({
    token: result.token,
    registry: options.registry,
    npmrcPath: options.npmrcPath,
    env: options.env,
  })
  return { ...result, savedTo }
}

function authHeaders(token, command, otp, sessionId) {
  if (typeof token !== 'string' || token.length === 0) {
    throw new Error('no npm token found; run npm login or set NODE_AUTH_TOKEN')
  }
  return webHeaders(command, {
    authorization: `Bearer ${token}`,
    'npm-session': sessionId ?? randomUUID(),
    ...(typeof otp === 'string' && otp.length > 0 ? { 'npm-otp': otp } : {}),
  })
}

/**
 * One authenticated registry call that understands the web-2FA challenge.
 * The registry answers 401 with authUrl/doneUrl instead of a redacted CLI
 * error; we give authUrl to the caller, poll doneUrl, then retry with npm-otp.
 */
async function authenticatedRequest(options) {
  const fetchImpl = options.fetchImpl ?? fetch
  const url = `${registryBase(options.registry)}${options.path}`
  const sessionId = options.sessionId ?? randomUUID()
  const run = (otp) => requestJson(fetchImpl, url, {
    method: options.method,
    headers: authHeaders(options.token, options.command ?? 'trust', otp, sessionId),
    body: options.body,
    signal: options.signal,
  }, options.requestTimeoutMs ?? 30_000)
  let result = await run(options.otp)
  if (result.ok) return result.body
  const challenge = result.body
  if (result.status === 401 && typeof challenge?.authUrl === 'string' && typeof challenge?.doneUrl === 'string') {
    if (typeof options.onAuthUrl !== 'function') {
      throw new Error('npm requires web authorization; pass onAuthUrl(url) so a human can approve it')
    }
    await options.onAuthUrl(challenge.authUrl)
    const otp = await waitForWebAuth({
      doneUrl: challenge.doneUrl,
      fetchImpl,
      sleep: options.sleep,
      intervalMs: options.pollIntervalMs,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    })
    result = await run(otp)
    if (result.ok) return result.body
  }
  throw registryError(result.status, result.body)
}

/** Build the GitHub Actions trust body npm's `trust github` sends. */
export function buildGithubTrustBody(options = {}) {
  const repository = options.repository
  const workflow = options.workflow
  if (typeof repository !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(repository)) {
    throw new Error('repository must be specified in the format owner/repo')
  }
  if (typeof workflow !== 'string' || workflow.length === 0 || workflow.includes('/') || workflow.includes('\\')) {
    throw new Error('workflow must be just the workflow filename (for example release.yml)')
  }
  if (!workflow.endsWith('.yml') && !workflow.endsWith('.yaml')) {
    throw new Error('workflow must end in .yml or .yaml')
  }
  const allowPublish = options.allowPublish !== false
  const allowStagePublish = options.allowStagePublish === true
  if (!allowPublish && !allowStagePublish) {
    throw new Error('at least one permission is required: allowPublish or allowStagePublish')
  }
  const permissions = []
  if (allowPublish) permissions.push('createPackage')
  if (allowStagePublish) permissions.push('createStagedPackage')
  return {
    type: 'github',
    claims: {
      repository,
      workflow_ref: { file: workflow },
      ...(typeof options.environment === 'string' && options.environment.length > 0 ? { environment: options.environment } : {}),
    },
    permissions,
  }
}

export async function configureNpmTrust(options = {}) {
  if (typeof options.packageName !== 'string' || options.packageName.length === 0) throw new Error('configureNpmTrust needs packageName')
  const body = buildGithubTrustBody(options)
  return authenticatedRequest({
    ...options,
    method: 'POST',
    path: `/-/package/${encodePackageName(options.packageName)}/trust`,
    body: JSON.stringify([body]),
    command: 'trust',
  })
}

export async function listNpmTrust(options = {}) {
  if (typeof options.packageName !== 'string' || options.packageName.length === 0) throw new Error('listNpmTrust needs packageName')
  return authenticatedRequest({
    ...options,
    method: 'GET',
    path: `/-/package/${encodePackageName(options.packageName)}/trust`,
    command: 'trust',
  })
}

export async function revokeNpmTrust(options = {}) {
  if (typeof options.packageName !== 'string' || options.packageName.length === 0) throw new Error('revokeNpmTrust needs packageName')
  if (typeof options.id !== 'string' || options.id.length === 0) throw new Error('revokeNpmTrust needs the trust id')
  return authenticatedRequest({
    ...options,
    method: 'DELETE',
    path: `/-/package/${encodePackageName(options.packageName)}/trust/${encodeURIComponent(options.id)}`,
    command: 'trust',
  })
}

/** `owner/repo` from package.json repository, when it points at GitHub. */
export function githubRepositoryFromManifest(manifest) {
  const raw = typeof manifest?.repository === 'string' ? manifest.repository : manifest?.repository?.url
  if (typeof raw !== 'string') return undefined
  const match = /github\.com[:/]([^/\s]+)\/([^/\s#]+?)(?:\.git)?$/.exec(raw)
  return match === null ? undefined : `${match[1]}/${match[2]}`
}
