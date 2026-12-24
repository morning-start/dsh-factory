import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const src = resolve(here, '..', 'src')
const standaloneRoots = ['workflow', 'infra'].map(name => resolve(src, name))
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
      const insideStandalone = standaloneRoots.some(root => target === root || target.startsWith(root + '\\') || target.startsWith(root + '/'))
      if (insideStandalone || target === sharedReport) continue
      violations.push(`${where} (crosses out of workflow/infra into the hosted half)`)
    }
  }
  assert.deepEqual(violations, [])
})
