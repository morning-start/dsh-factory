import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  buildGithubTrustBody,
  configureNpmTrust,
  encodePackageName,
  githubRepositoryFromManifest,
  listNpmTrust,
  npmLogin,
  readNpmToken,
  revokeNpmTrust,
  writeNpmToken,
} from '../dist/common/npm-account.js'

function fakeResponse(status, body, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get(name) {
        const found = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())
        return found ? found[1] : null
      },
    },
    async json() {
      return body
    },
  }
}

test('npm-account: package names, repository parsing and GitHub trust bodies are class-agnostic', () => {
  assert.equal(encodePackageName('@scope/pkg'), '@scope%2fpkg')
  assert.equal(encodePackageName('plain'), 'plain')
  assert.equal(githubRepositoryFromManifest({ repository: 'https://github.com/acme/widget.git' }), 'acme/widget')
  assert.equal(githubRepositoryFromManifest({ repository: { url: 'git+ssh://git@github.com/acme/widget.git' } }), 'acme/widget')

  const body = buildGithubTrustBody({ repository: 'acme/widget', workflow: 'release.yml' })
  assert.deepEqual(body, {
    type: 'github',
    claims: { repository: 'acme/widget', workflow_ref: { file: 'release.yml' } },
    permissions: ['createPackage'],
  })
  const staged = buildGithubTrustBody({
    repository: 'acme/widget',
    workflow: 'publish.yaml',
    environment: 'production',
    allowPublish: false,
    allowStagePublish: true,
  })
  assert.deepEqual(staged.permissions, ['createStagedPackage'])
  assert.equal(staged.claims.environment, 'production')
  assert.throws(() => buildGithubTrustBody({ repository: 'acme', workflow: 'release.yml' }), /owner\/repo/)
  assert.throws(() => buildGithubTrustBody({ repository: 'acme/widget', workflow: '.github/workflows/release.yml' }), /just the workflow filename/)
  assert.throws(() => buildGithubTrustBody({ repository: 'acme/widget', workflow: 'release.txt' }), /\.yml or \.yaml/)
})

test('npm-account: npmrc tokens are read and replaced without losing other config', () => {
  const dir = mkdtempSync(join(tmpdir(), 'factory-npm-account-'))
  try {
    const npmrcPath = join(dir, '.npmrc')
    writeFileSync(npmrcPath, 'registry=https://registry.npmjs.org/\n//registry.npmjs.org/:_authToken=old-token\nfoo=bar\n')
    assert.equal(readNpmToken({ registry: 'https://registry.npmjs.org', npmrcPath }), 'old-token')
    assert.equal(readNpmToken({ registry: 'https://registry.npmjs.org', npmrcPath, env: { NODE_AUTH_TOKEN: 'env-token' } }), 'env-token')

    const saved = writeNpmToken({ token: 'new-token', registry: 'https://registry.npmjs.org', npmrcPath })
    assert.equal(saved, npmrcPath)
    const text = readFileSync(npmrcPath, 'utf8')
    assert.match(text, /^registry=https:\/\/registry\.npmjs\.org\/$/m)
    assert.match(text, /^foo=bar$/m)
    assert.match(text, /^\/\/registry\.npmjs\.org\/:_authToken=new-token$/m)
    assert.doesNotMatch(text, /old-token/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('npm-account: web login obtains a session token without a TTY', async () => {
  let doneCalls = 0
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    if (url === 'http://registry.test/-/v1/login') {
      return fakeResponse(200, {
        loginUrl: 'https://www.npmjs.com/login?next=/login/cli/example',
        doneUrl: 'http://registry.test/-/v1/done?session=1',
      })
    }
    if (url === 'http://registry.test/-/v1/done?session=1') {
      doneCalls += 1
      return doneCalls === 1
        ? fakeResponse(202, {}, { 'retry-after': '0' })
        : fakeResponse(200, { token: 'session-token' })
    }
    throw new Error(`unexpected request ${url}`)
  }
  const authUrls = []
  const result = await npmLogin({
    registry: 'http://registry.test',
    fetchImpl,
    onAuthUrl: async (url) => authUrls.push(url),
    save: false,
    sleep: async () => {},
  })
  assert.equal(result.token, 'session-token')
  assert.deepEqual(authUrls, ['https://www.npmjs.com/login?next=/login/cli/example'])
  assert.equal(calls.length, 3)
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers['npm-auth-type'], 'web')
  assert.equal(calls[0].init.headers['npm-command'], 'login')
  assert.equal(calls[0].init.headers.authorization, undefined)
})

test('npm-account: trust calls complete the web-2FA challenge and retry with npm-otp', async () => {
  let trustCalls = 0
  let doneCalls = 0
  const requests = []
  const fetchImpl = async (url, init) => {
    requests.push({ url, init })
    if (url === 'http://registry.test/-/package/@scope%2fpkg/trust') {
      trustCalls += 1
      if (trustCalls === 1) {
        return fakeResponse(401, {
          authUrl: 'https://www.npmjs.com/auth/cli/example',
          doneUrl: 'http://registry.test/-/v1/done?session=2',
        })
      }
      assert.equal(init.headers['npm-otp'], 'otp-ticket')
      return fakeResponse(201, [{ id: 'trust-id', type: 'github', permissions: ['createPackage'] }])
    }
    if (url === 'http://registry.test/-/v1/done?session=2') {
      doneCalls += 1
      return doneCalls === 1
        ? fakeResponse(202, {}, { 'retry-after': '0' })
        : fakeResponse(200, { token: 'otp-ticket' })
    }
    throw new Error(`unexpected request ${url}`)
  }
  const authUrls = []
  const result = await configureNpmTrust({
    packageName: '@scope/pkg',
    repository: 'acme/widget',
    workflow: 'release.yml',
    token: 'session-token',
    registry: 'http://registry.test',
    fetchImpl,
    onAuthUrl: async (url) => authUrls.push(url),
    sleep: async () => {},
  })
  assert.equal(result[0].id, 'trust-id')
  assert.deepEqual(authUrls, ['https://www.npmjs.com/auth/cli/example'])
  assert.equal(requests.length, 4)
  assert.equal(requests[0].init.method, 'POST')
  assert.equal(requests[0].init.headers['npm-auth-type'], 'web')
  assert.equal(requests[0].init.headers['npm-command'], 'trust')
  assert.equal(requests[0].init.headers.authorization, 'Bearer session-token')
  assert.equal(requests[0].init.headers['npm-session'], requests[3].init.headers['npm-session'])
  assert.deepEqual(JSON.parse(requests[0].init.body), [buildGithubTrustBody({ repository: 'acme/widget', workflow: 'release.yml' })])
})

test('npm-account: list and revoke use the trust resource and require a token', async () => {
  const request = []
  const fetchImpl = async (url, init) => {
    request.push({ url, method: init.method, headers: init.headers })
    if (init.method === 'GET') return fakeResponse(200, [])
    return fakeResponse(200, {})
  }
  assert.deepEqual(await listNpmTrust({ packageName: '@scope/pkg', token: 't', registry: 'http://registry.test', fetchImpl }), [])
  assert.deepEqual(await revokeNpmTrust({ packageName: '@scope/pkg', id: 'trust-id', token: 't', registry: 'http://registry.test', fetchImpl }), {})
  assert.equal(request[0].method, 'GET')
  assert.equal(request[0].url, 'http://registry.test/-/package/@scope%2fpkg/trust')
  assert.equal(request[1].method, 'DELETE')
  assert.equal(request[1].url, 'http://registry.test/-/package/@scope%2fpkg/trust/trust-id')
  await assert.rejects(() => listNpmTrust({ packageName: '@scope/pkg', registry: 'http://registry.test', fetchImpl }), /no npm token/)
})
