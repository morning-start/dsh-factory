import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const src = resolve(here, '..', 'src')
const commonRoot = resolve(src, 'common')
const standaloneRoots = ['workflow', 'infra'].map(name => resolve(src, name))
const allStandaloneRoots = [commonRoot, ...standaloneRoots]
const sharedReport = resolve(src, 'report.ts')

function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else if (/\.(?:js|ts)$/.test(name) && !name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

function isInside(root, target) {
  return target === root || target.startsWith(root + '\\') || target.startsWith(root + '/')
}

/**
 * Specifiers from static imports/exports (anchored at line start, so prose in
 * comments cannot match) and dynamic `import('...')`.
 */
function specifiersOf(text) {
  const staticOnes = [
    ...text.matchAll(
      /^(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm,
    ),
  ].map(match => match[1])
  const dynamicOnes = [...text.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map(
    match => match[1],
  )
  return [...new Set([...staticOnes, ...dynamicOnes])]
}

test('common is a leaf: Node built-ins and its own files only', () => {
  const violations = []
  for (const file of walk(commonRoot)) {
    const text = readFileSync(file, 'utf8')
    for (const specifier of specifiersOf(text)) {
      const where = `${relative(src, file)} -> ${specifier}`
      if (specifier.startsWith('node:')) continue
      if (!specifier.startsWith('.')) {
        violations.push(`${where} (bare package: the common layer must use Node built-ins only)`)
        continue
      }
      const target = resolve(dirname(file), specifier)
      if (!isInside(commonRoot, target)) {
        violations.push(`${where} (crosses out of common into a class SDK, host or product module)`)
      }
    }
  }
  assert.deepEqual(violations, [])
})

test('workflow and infra stay independent of the hosted runtime, DSH, Cordis and external packages', () => {
  const violations = []
  for (const file of standaloneRoots.flatMap(root => walk(root))) {
    const text = readFileSync(file, 'utf8')
    for (const specifier of specifiersOf(text)) {
      const where = `${relative(src, file)} -> ${specifier}`
      if (specifier.startsWith('node:')) continue
      if (!specifier.startsWith('.')) {
        violations.push(`${where} (bare package: the standalone half must use Node built-ins only)`)
        continue
      }
      const target = resolve(dirname(file), specifier)
      const allowed = allStandaloneRoots.some(root => isInside(root, target)) || target === sharedReport
      if (!allowed) {
        violations.push(`${where} (crosses out of workflow/infra/common into the hosted half)`)
      }
    }
  }
  assert.deepEqual(violations, [])
})

test('the common layer carries no product defaults or host references', () => {
  const violations = []
  for (const file of walk(commonRoot)) {
    const text = readFileSync(file, 'utf8')
    if (/dsh|deepseek|magpie/i.test(text)) {
      violations.push(relative(src, file))
    }
  }
  assert.deepEqual(violations, [])
})
