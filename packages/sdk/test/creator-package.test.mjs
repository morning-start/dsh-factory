import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkCreatorPackage } from '../dist/testing.js'

const roots = []
function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'factory-creator-package-'))
  roots.push(dir)
  return dir
}
test.after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true })
})

function packageAt(dir, { dependencies, exports, entry }) {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: '@scope/example',
    version: '0.1.0',
    type: 'module',
    exports,
    ...(dependencies === undefined ? {} : { dependencies }),
  }, null, 2))
  writeFileSync(join(dir, 'index.js'), entry)
}

const sdkDep = { '@morning-start/dsh-factory-sdk': '^0.1.0' }

test('checkCreatorPackage finds a Creator through nested export conditions and runs conformance', async () => {
  const dir = fresh()
  packageAt(dir, {
    dependencies: sdkDep,
    exports: { '.': { types: './index.d.ts', default: './index.js' }, './package.json': './package.json' },
    entry: [
      "export const manifest = { id: 'dsh.example.conformance', version: '0.1.0', displayName: 'Example', requires: ['tools'], configSchema: value => value ?? {}, contractVersion: '1.0' }",
      "export async function activateCreator(ctx) { await ctx.tools.register({ name: 'echo' }); return { deactivate() {} } }",
    ].join('\n'),
  })
  const result = await checkCreatorPackage(dir)
  assert.equal(result.applicable, true)
  assert.equal(result.ok, true)
  assert.equal(result.entry, 'index.js')
  assert.deepEqual(result.problems, [])
  assert.deepEqual(result.tools, ['dsh.example.conformance.echo'])
})

test('checkCreatorPackage ignores a plain bundle that merely depends on the SDK', async () => {
  const dir = fresh()
  packageAt(dir, {
    dependencies: sdkDep,
    exports: { '.': './index.js' },
    entry: "export const name = 'plain'\nexport function apply() {}\n",
  })
  assert.deepEqual(await checkCreatorPackage(dir), { applicable: false, ok: true, problems: [], tools: [] })
})

test('checkCreatorPackage ignores a package that does not declare the SDK dependency', async () => {
  const dir = fresh()
  packageAt(dir, {
    exports: { '.': './index.js' },
    entry: [
      "export const manifest = { id: 'dsh.example.nope', version: '0.1.0', displayName: 'No', requires: [], configSchema: value => value ?? {}, contractVersion: '1.0' }",
      'export function activateCreator() {}',
    ].join('\n'),
  })
  assert.equal((await checkCreatorPackage(dir)).applicable, false)
})

test('checkCreatorPackage reports manifest problems without activating', async () => {
  const dir = fresh()
  packageAt(dir, {
    dependencies: sdkDep,
    exports: { '.': './index.js' },
    entry: [
      "export const manifest = { id: 'dsh.example.bad', version: '0.1.0', displayName: 'Bad', requires: [], configSchema: value => value ?? {}, contractVersion: '9.9' }",
      'export function activateCreator() { throw new Error("must not be called") }',
    ].join('\n'),
  })
  const result = await checkCreatorPackage(dir)
  assert.equal(result.applicable, true)
  assert.equal(result.ok, false)
  assert.ok(result.problems.some(problem => problem.includes('contractVersion')))
})

test('checkCreatorPackage reports a broken Creator entry as a problem instead of throwing', async () => {
  const dir = fresh()
  packageAt(dir, {
    dependencies: sdkDep,
    exports: { '.': './index.js' },
    entry: [
      "export const manifest = { id: 'dsh.example.throws', version: '0.1.0', displayName: 'Throws', requires: [], configSchema: value => value ?? {}, contractVersion: '1.0' }",
      "export function activateCreator() { throw new Error('activate exploded') }",
    ].join('\n'),
  })
  const result = await checkCreatorPackage(dir)
  assert.equal(result.applicable, true)
  assert.equal(result.ok, false)
  assert.ok(result.problems.some(problem => problem.includes('activate exploded')))
})
