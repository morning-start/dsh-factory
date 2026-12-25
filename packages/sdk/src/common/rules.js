/**
 * Class-agnostic declarative structure checks.
 *
 * A scheme's recipe (or a project's checks.json) declares the invariants its
 * output must satisfy, and this module runs the generic ones. Rule types that
 * know about a specific ecosystem (a host manifest, a plugin template contract,
 * an error-card format) are supplied by the class SDK through
 * `options.handlers`; the engine itself imports no class contract, host or
 * product module.
 *
 * The result shape matches `bundle-check` on purpose: one renderer, one
 * vocabulary (pass / warn / fail), so a caller can concatenate both.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { render, test } from './generate.js'
import { covers, exists, walk } from './infra/fs-walk.js'

/**
 * @param {string} root - the generated directory.
 * @param {object[]} rules - rule descriptors (see `rule-types.js`).
 * @param {object} [values] - recipe values, for `{{placeholder}}` in rule fields.
 * @param {object} [options] - `handlers` maps a class-specific rule type to
 *   `async (ctx) => ({ passed, message })`; `update` lets contract-drift rewrite.
 * @returns {Promise<{ok: boolean, summary: {pass: number, warn: number, fail: number}, checks: object[]}>}
 */
export async function runRules(root, rules, values = {}, options = {}) {
  const checks = []
  for (const rule of rules) {
    if (rule.when !== undefined && !test(rule.when, values)) continue
    const level = rule.level === 'warn' ? 'warn' : 'fail'
    let result
    try {
      result = await runRule(root, rule, values, options)
    } catch (error) {
      result = { passed: false, message: `${rule.type} threw: ${error.message}` }
    }
    checks.push({
      id: rule.id ?? rule.type,
      status: result.passed ? 'pass' : level,
      message: result.message,
    })
  }
  const summary = { pass: 0, warn: 0, fail: 0 }
  for (const check of checks) summary[check.status] += 1
  return { ok: summary.fail === 0, summary, checks }
}

async function runRule(root, rule, values, options = {}) {
  const at = (value) => render(String(value), values)
  const handler = options.handlers?.[rule.type]
  if (typeof handler === 'function') {
    return handler({ root, rule, values, options, at })
  }
  switch (rule.type) {
    case 'suite-registered': {
      // A regression suite nobody knows about is a suite nobody runs. The document
      // table is where a person finds out which scripts exist, so it has to be
      // true in both directions: every suite listed, and nothing listed that is
      // not there.
      const directory = rule.directory ?? 'scripts'
      const pattern = new RegExp(rule.pattern ?? '^try-.*\\.mjs$')
      const document = rule.document ?? 'AGENTS.md'
      const files = await walk(root)
      const suites = files
        .filter(file => file.startsWith(`${directory}/`) && pattern.test(file.slice(directory.length + 1)))
        .map(file => file.slice(directory.length + 1))
        .filter(name => !String(rule.ignore ?? '').length || !covers(rule.ignore, name))

      let text = ''
      try {
        text = await readFile(join(root, document), 'utf8')
      } catch {
        return { passed: false, message: `${document} is missing, so no suite can be registered in it` }
      }

      const unlisted = suites.filter(name => !text.includes(name))
      const mentioned = [...text.matchAll(/`(scripts\/)?(try-[a-z0-9-]+\.mjs)`/g)].map(match => match[2])
      const ghosts = [...new Set(mentioned)].filter(name => !suites.includes(name))

      const problems = []
      if (unlisted.length > 0) problems.push(`not in ${document}: ${unlisted.join(', ')}`)
      if (ghosts.length > 0) problems.push(`listed in ${document} but missing: ${ghosts.join(', ')}`)
      return {
        passed: problems.length === 0,
        message: problems.length === 0
          ? `${suites.length} regression suites are all registered in ${document}`
          : problems.join('; '),
      }
    }
    case 'phantom-command': {
      // A document telling people to run a subcommand that does not exist sends
      // them off to build the thing by hand — measured: 7 minutes instead of
      // seconds, because every step the engine automates gets redone manually.
      const files = await walk(root)
      const patterns = (Array.isArray(rule.patterns) ? rule.patterns : []).map(source => new RegExp(source))
      const exclude = Array.isArray(rule.exclude) ? rule.exclude : []
      const extensions = rule.extensions ?? ['.md', '.mjs', '.js']
      const offenders = []

      for (const file of files) {
        if (exclude.some(pattern => covers(pattern, file))) continue
        if (!extensions.some(extension => file.endsWith(extension))) continue
        const text = await readFile(join(root, file), 'utf8')
        const lines = text.split(/\r?\n/)
        for (const [index, line] of lines.entries()) {
          // A line that says the command does NOT exist is the fix, not the bug.
          if (/没有|不存在|not a subcommand|does not exist|no such/i.test(line)) continue
          for (const pattern of patterns) {
            const hit = pattern.exec(line)
            if (hit === null) continue
            offenders.push(`${file}:${index + 1} (${hit[0].trim()})`)
          }
        }
      }

      return {
        passed: offenders.length === 0,
        message: offenders.length === 0
          ? 'no document points at a command the host does not have'
          : `documented but nonexistent: ${offenders.join(', ')}`,
      }
    }
    case 'file-exists': {
      const path = at(rule.path)
      return { passed: await exists(join(root, path)), message: rule.message ?? `${path} exists` }
    }
    case 'file-absent': {
      const path = at(rule.path)
      return { passed: !(await exists(join(root, path))), message: rule.message ?? `${path} is absent` }
    }
    case 'placeholder-free': {
      const files = await walk(root)
      const excluded = Array.isArray(rule.exclude) ? rule.exclude : []
      // Tokens that belong to the output, not to the template, are listed by the
      // caller in `allow`; everything else is prose that was left unresolved.
      const allowed = new Set(Array.isArray(rule.allow) ? rule.allow : [])
      const offenders = []
      for (const file of files) {
        if (excluded.some(pattern => covers(pattern, file))) continue
        const text = await readFile(join(root, file), 'utf8')
        const leftovers = [...text.matchAll(/\{\{([A-Za-z0-9_]+)(?:\|[a-z]+)?\}\}/g)]
          .map(match => match[1])
          .filter(name => !allowed.has(name))
        if (leftovers.length > 0) offenders.push(`${file} ({{${leftovers[0]}}})`)
      }
      return {
        passed: offenders.length === 0,
        message: offenders.length === 0 ? 'no unresolved placeholders' : `unresolved placeholders in: ${offenders.join(', ')}`,
      }
    }
    case 'files-listed': {
      const manifestPath = rule.manifest ?? 'package.json'
      const manifest = JSON.parse(await readFile(join(root, manifestPath), 'utf8'))
      const listed = Array.isArray(manifest.files) ? manifest.files : []
      const excluded = Array.isArray(rule.exclude) ? rule.exclude : []
      const files = await walk(root)
      const uncovered = files.filter(file => file !== manifestPath
        && !excluded.some(pattern => covers(pattern, file))
        && !listed.some(pattern => covers(pattern, file)))
      return {
        passed: uncovered.length === 0,
        message: uncovered.length === 0
          ? `every generated file is inside ${manifestPath} "files"`
          : `not covered by ${manifestPath} "files": ${uncovered.join(', ')}`,
      }
    }
    case 'json-field': {
      const path = at(rule.path)
      let parsed
      try {
        parsed = JSON.parse(await readFile(join(root, path), 'utf8'))
      } catch (error) {
        return { passed: false, message: `${path} is not readable JSON: ${error.message}` }
      }
      const value = rule.field.split('.').reduce((current, key) => (current === null || current === undefined ? undefined : current[key]), parsed)
      const ok = rule.equals === undefined ? value !== undefined : JSON.stringify(value) === JSON.stringify(rule.equals)
      return {
        passed: ok,
        message: ok ? `${path} has ${rule.field}` : `${path} is missing ${rule.field}${rule.equals === undefined ? '' : ` (expected ${JSON.stringify(rule.equals)})`}`,
      }
    }
    case 'frontmatter-name': {
      const path = at(rule.path)
      let text
      try {
        text = await readFile(join(root, path), 'utf8')
      } catch {
        return { passed: false, message: `${path} does not exist` }
      }
      const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
      if (block === null) return { passed: false, message: `${path} has no frontmatter` }
      const match = /^name:\s*(.+)$/m.exec(block[1])
      if (match === null) return { passed: false, message: `${path} frontmatter has no name` }
      const actual = match[1].trim().replace(/^["']|["']$/g, '')
      const expected = at(rule.equals ?? '')
      return {
        passed: expected === '' || actual === expected,
        message: expected === '' ? `${path} frontmatter name is ${actual}` : `${path} frontmatter name is ${actual} (expected ${expected})`,
      }
    }
    case 'doc-links': {
      const skip = new Set(rule.skip ?? ['node_modules', '.git', 'tmp', '.tmp', '.debug', 'dist', 'coverage'])
      const exclude = (rule.exclude ?? []).map(pattern => new RegExp(pattern))
      const docs = (await walk(root)).filter(file => file.endsWith('.md') && !isUnder(file, skip))
      const broken = []
      let checked = 0
      for (const doc of docs) {
        const text = await readFile(join(root, doc), 'utf8')
        for (const match of text.matchAll(/\[([^\]]*)\]\(([^)\s]+)\)/g)) {
          const target = match[2]
          if (/^(https?:|mailto:|#|\/)/.test(target)) continue
          const clean = target.split('#')[0]
          if (clean.length === 0) continue
          if (exclude.some(pattern => pattern.test(clean))) continue
          checked += 1
          const resolved = join(root, doc, '..', clean)
          if (!(await exists(resolved))) broken.push(`${doc} → ${target}`)
        }
      }
      return {
        passed: broken.length === 0,
        message: broken.length === 0
          ? `${docs.length} markdown file(s), ${checked} relative link(s), none broken`
          : `${broken.length} broken link(s): ${broken.slice(0, 6).join(' | ')}${broken.length > 6 ? ` …` : ''}`,
      }
    }
    case 'locale-parity': {
      const files = Array.isArray(rule.files) ? rule.files : ['locale/en.json', 'locale/zh.json']
      const keysets = []
      for (const file of files) {
        const path = at(file)
        let parsed
        try {
          parsed = JSON.parse(await readFile(join(root, path), 'utf8'))
        } catch (error) {
          return { passed: false, message: `${path} is not readable JSON: ${error.message}` }
        }
        keysets.push({ file: path, keys: new Set(flattenKeys(parsed)) })
      }
      const problems = []
      for (const current of keysets) {
        for (const other of keysets) {
          if (current === other) continue
          const missing = [...other.keys].filter(key => !current.keys.has(key))
          if (missing.length > 0) problems.push(`${current.file} is missing ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` (+${missing.length - 5})` : ''} from ${other.file}`)
        }
      }
      return {
        passed: problems.length === 0,
        message: problems.length === 0
          ? `${files.length} locale file(s) carry the same keys`
          : problems.join(' | '),
      }
    }
    case 'import-boundary': {
      const sourceRoot = rule.root ?? 'src'
      const extensions = rule.extensions ?? ['.ts', '.tsx', '.js', '.mjs']
      const layers = rule.layers ?? {}
      const builtins = rule.builtins ?? {}
      const allowExternal = new Set(rule.allowExternal ?? [])
      const files = (await walk(join(root, sourceRoot))).filter(file => extensions.some(extension => file.endsWith(extension)))
      const violations = []
      for (const file of files) {
        const layer = layerOf(file, Object.keys(layers))
        if (layer === undefined) continue
        const text = await readFile(join(root, sourceRoot, file), 'utf8')
        for (const match of text.matchAll(IMPORT_PATTERN)) {
          const specifier = match[1]
          const target = layerOf(specifier, Object.keys(layers), /^\.\.?\/+/)
          if (target !== undefined && (layers[layer] ?? []).includes(target)) {
            violations.push(`${sourceRoot}/${file}: ${layer} must not import ${target} (${specifier})`)
            continue
          }
          const bare = /^[a-z][a-z0-9-]*$/.exec(specifier.replace(/^node:/, ''))
          if (bare !== null && (builtins[layer] ?? []).includes(bare[0])) {
            violations.push(`${sourceRoot}/${file}: ${layer} must not import ${bare[0]}`)
            continue
          }
          const external = !specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('node:')
          if (external && !allowExternal.has(layer) && !(builtins[layer] ?? []).includes(specifier)) {
            violations.push(`${sourceRoot}/${file}: ${layer} must not import the package ${specifier}`)
          }
        }
      }
      return {
        passed: violations.length === 0,
        message: violations.length === 0
          ? `${files.length} file(s) under ${sourceRoot} respect the layer boundaries`
          : `${violations.length} violation(s): ${violations.slice(0, 5).join(' | ')}${violations.length > 5 ? ' …' : ''}`,
      }
    }
    case 'no-console': {
      const sourceRoot = rule.root ?? 'src'
      const extensions = rule.extensions ?? ['.ts', '.tsx', '.js', '.mjs']
      const layers = rule.layers ?? []
      const files = (await walk(join(root, sourceRoot))).filter(file => extensions.some(extension => file.endsWith(extension)))
      const offenders = []
      for (const file of files) {
        if (layers.length > 0 && !layers.includes(file.split('/')[0])) continue
        const text = await readFile(join(root, sourceRoot, file), 'utf8')
        if (CONSOLE_PATTERN.test(text)) offenders.push(`${sourceRoot}/${file}`)
      }
      return {
        passed: offenders.length === 0,
        message: offenders.length === 0
          ? `no console logging under ${sourceRoot}${layers.length > 0 ? ` in ${layers.join(', ')}` : ''}`
          : `console logging in: ${offenders.slice(0, 6).join(', ')}${offenders.length > 6 ? ' …' : ''}`,
      }
    }
    case 'file-contains': {
      const path = at(rule.path)
      let text
      try {
        text = await readFile(join(root, path), 'utf8')
      } catch {
        return { passed: false, message: `${path} does not exist` }
      }
      const needles = Array.isArray(rule.contains) ? rule.contains : [rule.contains]
      const missing = needles.filter(needle => !text.includes(at(needle)))
      return {
        passed: missing.length === 0,
        message: missing.length === 0
          ? `${path} contains ${needles.length === 1 ? 'the expected text' : `all ${needles.length} expected fragments`}`
          : `${path} is missing: ${missing.map(item => JSON.stringify(at(item))).join(', ')}`,
      }
    }
    case 'contract-drift': {
      const file = at(rule.file)
      const generator = at(rule.generator)
      const mode = rule.mode ?? 'stdout'
      const path = join(root, file)
      const before = existsSync(path) ? readFileSync(path, 'utf8') : undefined

      if (mode === 'file') {
        // The generator writes the file itself; a change means the committed copy
        // was stale. With `update` the rewrite is the fix, so it counts as passing.
        if (before === undefined) {
          return { passed: false, message: `${file} does not exist; run \`${generator}\`` }
        }
        const beforeHash = fingerprint(before)
        const run = spawnSync(generator, { cwd: root, shell: true, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 })
        if (run.status !== 0) {
          return { passed: false, message: `generator failed (${run.status}): ${clip(run.stderr || run.stdout, 300)}` }
        }
        if (!existsSync(path)) return { passed: false, message: `generator removed ${file}` }
        const changed = fingerprint(readFileSync(path, 'utf8')) !== beforeHash
        if (!changed) return { passed: true, message: `${file} matches its generator` }
        return options.update === true
          ? { passed: true, message: `${file} regenerated` }
          : { passed: false, message: `${file} was out of date; the generator rewrote it (run with update to keep it)` }
      }

      if (mode !== 'stdout') throw new Error(`contract-drift: unknown mode "${mode}"`)
      const run = spawnSync(generator, { cwd: root, shell: true, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 })
      if (run.status !== 0) {
        return { passed: false, message: `generator failed (${run.status}): ${clip(run.stderr || run.stdout, 300)}` }
      }
      const expected = normalize(run.stdout)
      const actual = before === undefined ? undefined : normalize(before)
      if (actual === expected) return { passed: true, message: `${file} matches its generator` }
      if (options.update === true) {
        writeFileSync(path, expected, 'utf8')
        return { passed: true, message: `${file} regenerated from \`${generator}\`` }
      }
      if (actual === undefined) return { passed: false, message: `${file} does not exist; run \`${generator}\`` }
      return { passed: false, message: `${file} differs from its generator${firstDifference(actual, expected)}` }
    }
    default:
      throw new Error(`unknown rule type "${rule.type}"`)
  }
}

/* -------------------------------------------------------------- helpers */

const IMPORT_PATTERN = /(?:^|\n)[ \t]*(?:import|export)\s+(?:type\s+)?(?:[^'"\n]*?\sfrom\s+)?['"]([^'"]+)['"]/g
const CONSOLE_PATTERN = /\bconsole\s*\.\s*(log|info|debug)\s*\(/

/** The layer a path or an import specifier belongs to. */
function layerOf(value, layers) {
  const segments = String(value).replace(/\\/g, '/').split('/')
  const first = segments.find(segment => segment !== '.' && segment !== '..')
  return first !== undefined && layers.includes(first) ? first : undefined
}

/** Dotted keys of a JSON tree, so two locale files can be compared by shape. */
function flattenKeys(value, prefix = '') {
  if (value === null || typeof value !== 'object') return [prefix]
  const keys = []
  for (const [key, child] of Object.entries(value)) {
    const path = prefix.length === 0 ? key : `${prefix}.${key}`
    if (child !== null && typeof child === 'object') keys.push(...flattenKeys(child, path))
    else keys.push(path)
  }
  return keys
}

function isUnder(file, skip) {
  return file.split('/').some(segment => skip.has(segment))
}

function clip(value, limit = 300) {
  const text = typeof value === 'string' ? value : String(value ?? '')
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

/** Compare generators and files after line endings and trailing space stop mattering. */
function normalize(text) {
  return String(text).replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').replace(/\n+$/, '\n')
}

function fingerprint(text) {
  return normalize(text)
}

/** The first line where the committed copy and the generator disagree. */
function firstDifference(actual, expected) {
  const left = actual.split('\n')
  const right = expected.split('\n')
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    if (left[index] !== right[index]) {
      return ` (first difference at line ${index + 1}: ${clip(JSON.stringify(left[index] ?? '<missing>'), 80)} vs ${clip(JSON.stringify(right[index] ?? '<missing>'), 80)})`
    }
  }
  return ''
}
