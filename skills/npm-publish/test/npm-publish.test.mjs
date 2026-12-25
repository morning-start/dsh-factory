import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import {
  classifyRegistryState,
  encodePackageName,
  fetchRegistryState,
} from '../scripts/npm-publish.mjs'

const script = fileURLToPath(new URL('../scripts/npm-publish.mjs', import.meta.url))

test('encodePackageName keeps the @ and encodes the scope separator like npa', () => {
  assert.equal(encodePackageName('@scope/pkg'), '@scope%2fpkg')
  assert.equal(encodePackageName('plain-pkg'), 'plain-pkg')
})

test('classifyRegistryState separates absent, published, copy-lag and version-not-published', () => {
  assert.equal(classifyRegistryState({ rootStatus: 404, versionStatus: 404, version: '1.0.0' }), 'absent')
  assert.equal(classifyRegistryState({ rootStatus: 200, versionStatus: 200, version: '1.0.0' }), 'published')
  assert.equal(classifyRegistryState({ rootStatus: 404, versionStatus: 200, version: '1.0.0' }), 'copy-lag')
  assert.equal(classifyRegistryState({ rootStatus: 200, versionStatus: 404, version: '1.0.0' }), 'version-not-published')
})

test('fetchRegistryState reads root and version documents from a registry-shaped server', async () => {
  const server = createServer((request, response) => {
    const url = request.url ?? ''
    const send = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    }
    if (url === '/@scope%2flagonly') return send(404, { error: 'not found' })
    if (url === '/@scope%2flagonly/1.0.0') {
      return send(200, { version: '1.0.0', _npmUser: { name: 'alice' }, dist: { attestations: { url: 'x' } } })
    }
    if (url === '/@scope%2fpublished') {
      return send(200, { 'dist-tags': { latest: '1.0.0' } })
    }
    if (url === '/@scope%2fpublished/1.0.0') {
      return send(200, { version: '1.0.0', _npmUser: { name: 'GitHub Actions' } })
    }
    return send(404, { error: 'not found' })
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const { port } = server.address()
  try {
    const registry = `http://127.0.0.1:${port}`
    const lag = await fetchRegistryState('@scope/lagonly', '1.0.0', { registry })
    assert.equal(lag.state, 'copy-lag')
    assert.equal(lag.npmUser.name, 'alice')
    assert.equal(lag.attestations, true)

    const published = await fetchRegistryState('@scope/published', '1.0.0', { registry })
    assert.equal(published.state, 'published')
    assert.equal(published.latest, '1.0.0')
    assert.equal(published.attestations, false)
  } finally {
    await new Promise(done => server.close(done))
  }
})

test('the CLI trust plan prints the GitHub trust body without touching the network', () => {
  const dir = mkdtempSync(join(tmpdir(), 'npm-publish-trust-plan-'))
  try {
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify({
      name: '@scope/pkg',
      version: '1.0.0',
      repository: { url: 'https://github.com/acme/widget.git' },
      description: 'a tiny fixture package for the npm-publish trust plan test',
      exports: { '.': './index.js' },
    }, null, 2)}\n`)
    const run = spawnSync(process.execPath, [script, 'trust', 'plan', dir, '--file', 'release.yml'], { encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    assert.match(run.stdout, /trust-plan: @scope\/pkg/)
    assert.match(run.stdout, /"repository": "acme\/widget"/)
    assert.match(run.stdout, /"createPackage"/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('first-release refuses to publish when the trust half is not specified', () => {
  const dir = mkdtempSync(join(tmpdir(), 'npm-publish-first-release-'))
  try {
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify({
      name: '@scope/first-release-fixture',
      version: '1.0.0',
      description: 'a fixture for the first-release validation test',
      exports: { '.': './index.js' },
    })}\n`)
    const run = spawnSync(process.execPath, [
      script, 'first-release', dir, '--yes', '--repo', 'acme/widget',
    ], { encoding: 'utf8' })
    assert.equal(run.status, 2)
    assert.match(run.stderr, /trust needs --file <workflow\.yml>/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the CLI check subcommand reports readiness for a minimal publishable package', () => {
  const dir = mkdtempSync(join(tmpdir(), 'npm-publish-skill-'))
  try {
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify({
      name: '@scope/pkg',
      version: '1.0.0',
      description: 'a tiny fixture package for the npm-publish skill test',
      exports: { '.': './index.js' },
      files: ['index.js', 'README.md'],
    }, null, 2)}\n`)
    writeFileSync(join(dir, 'index.js'), 'export const value = 1\n')
    writeFileSync(join(dir, 'README.md'), '# fixture\n')
    const run = spawnSync(process.execPath, [script, 'check', dir], { encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    assert.match(run.stdout, /ok: true/)
    assert.match(run.stdout, /release:manifest/)
    assert.equal(readFileSync(join(dir, 'package.json'), 'utf8').includes('"version": "1.0.0"'), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
