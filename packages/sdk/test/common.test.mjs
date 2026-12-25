import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectRelease, parseVersion, publishRelease, satisfies } from '../dist/common/release.js'
import { handleRepo } from '../dist/common/repo.js'
import { entrySlug, renderEntry } from '../dist/common/market.js'
import { runRules } from '../dist/common/rules.js'
import { loadChecks, runProjectChecks } from '../dist/common/checks.js'

const roots = []
function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'factory-common-'))
  roots.push(dir)
  return dir
}
test.after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true })
})

test('common release: generic semver, readiness and injectable extra checks', async () => {
  assert.equal(JSON.stringify(parseVersion('1.2.3')), JSON.stringify({ major: 1, minor: 2, patch: 3 }))
  assert.equal(satisfies('1.3.0', '^1.2.3'), true)

  const dir = fresh()
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'example-package',
    version: '1.0.0',
    description: 'A generic package for the common release test.',
    exports: { '.': './index.js' },
  }))
  writeFileSync(join(dir, 'index.js'), 'export default {}\n')
  writeFileSync(join(dir, 'README.md'), '# example\n')

  let extra = 0
  const report = await inspectRelease(dir, {
    surface: { files: ['package.json', 'README.md', 'index.js'], totalSize: 100, source: 'test' },
    extraChecks: ({ add }) => { extra += 1; add('product:extra', true, 'injected check') },
  })
  assert.equal(report.ok, true, JSON.stringify(report.checks.filter(item => item.status !== 'pass')))
  assert.equal(extra, 1)
  assert.ok(report.checks.some(check => check.id === 'product:extra'))
})

test('common release: publish flags carry registry, access and the provenance override', () => {
  const dir = fresh()
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@scope/example', version: '1.0.0' }))
  const stub = join(dir, 'stub.mjs')
  writeFileSync(stub, 'console.log(process.argv.slice(2).join(" "))\n')
  const result = publishRelease(dir, {
    publisher: { kind: 'npm', command: `node "${stub}"` },
    confirmed: true,
    access: 'public',
    registry: 'https://registry.npmjs.org',
    provenance: false,
  })
  assert.equal(result.ok, true)
  assert.match(result.output, /--tag latest/)
  assert.match(result.output, /--access public/)
  assert.match(result.output, /--registry https:\/\/registry\.npmjs\.org/)
  assert.match(result.output, /--provenance=false/)
})

test('common repo: the product topic must be injected, never defaulted', () => {
  const dir = fresh()
  assert.throws(() => handleRepo({ dir, run: () => '' }), /plan\.topic is required/)
})

test('common market: URL slug and YAML rendering are class-agnostic', () => {
  assert.equal(entrySlug('https://github.com/owner/repo'), 'owner__repo.yml')
  assert.equal(entrySlug('https://github.com/owner/repo/tree/main/packages/x'), 'owner__repo--packages-x.yml')
  const yaml = renderEntry({ url: 'https://github.com/owner/repo', description: { en: 'One line.' } })
  assert.match(yaml, /^url: https:\/\/github\.com\/owner\/repo$/m)
  assert.match(yaml, /^description:$/m)
  assert.match(yaml, /^ {2}en: 'One line\.'$/m)
})

test('common rules: generic types run and product types are injectable', async () => {
  const dir = fresh()
  writeFileSync(join(dir, 'present.txt'), 'ok\n')
  const generic = await runRules(dir, [{ id: 'exists', type: 'file-exists', path: 'present.txt' }])
  assert.equal(generic.ok, true)

  const handled = await runRules(dir, [{ id: 'product', type: 'product-rule' }], {}, {
    handlers: { 'product-rule': async ({ rule }) => ({ passed: true, message: `${rule.type} handled` }) },
  })
  assert.equal(handled.ok, true)
  assert.match(handled.checks[0].message, /product-rule handled/)

  const unhandled = await runRules(dir, [{ id: 'product', type: 'product-rule' }])
  assert.equal(unhandled.ok, false)
  assert.match(unhandled.checks[0].message, /unknown rule type/)
})

test('common checks: load and run a plain checks.json', async () => {
  const dir = fresh()
  mkdirSync(join(dir, 'locale'))
  writeFileSync(join(dir, 'locale', 'en.json'), JSON.stringify({ a: { b: 1 } }))
  writeFileSync(join(dir, 'locale', 'zh.json'), JSON.stringify({ a: { b: 2 } }))
  writeFileSync(join(dir, 'checks.json'), JSON.stringify({
    version: 1,
    rules: [
      { id: 'locale', type: 'locale-parity' },
      { id: 'manifest', type: 'file-exists', path: 'package.json', level: 'warn' },
    ],
  }))
  const loaded = await loadChecks(dir)
  assert.equal(loaded.config.rules.length, 2)
  const report = await runProjectChecks(dir)
  assert.equal(report.checks.find(check => check.id === 'locale').status, 'pass')
  assert.equal(report.checks.find(check => check.id === 'manifest').status, 'warn')
})
