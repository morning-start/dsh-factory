/**
 * Project checks: run the rules a project declares in `checks.json`.
 *
 * This module is the generic runner: the config file name, the known rule
 * types and any class-specific handlers are supplied by the caller. A class SDK
 * wraps it with its own vocabulary; a plain project can use the generic one.
 */

import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { RULE_TYPES as COMMON_RULE_TYPES } from './rule-types.js'
import { runRules } from './rules.js'

const CONFIG_NAMES = ['checks.json']

/**
 * Load a project's checks file.
 * @param {string} root - the project directory.
 * @param {string} [configPath] - an explicit file, instead of the conventional names.
 * @param {{configNames?: string[], ruleTypes?: string[]}} [options]
 */
export async function loadChecks(root, configPath, options = {}) {
  const configNames = options.configNames ?? CONFIG_NAMES
  const ruleTypes = options.ruleTypes ?? COMMON_RULE_TYPES
  const candidates = configPath === undefined ? configNames.map(name => join(root, name)) : [resolve(configPath)]
  for (const candidate of candidates) {
    let text
    try {
      text = await readFile(candidate, 'utf8')
    } catch {
      continue
    }
    let config
    try {
      config = JSON.parse(text)
    } catch (error) {
      throw new Error(`${candidate} is not valid JSON: ${error.message}`)
    }
    if (!Array.isArray(config.rules) || config.rules.length === 0) {
      throw new Error(`${candidate} needs a non-empty "rules" array`)
    }
    // A hand-written checks file is where a stray comma or a renamed rule type
    // lands. Check both here, where the file name is in hand, so the reader gets
    // "checks.json: rule 3 has unknown type \"doc-link\"" instead of a TypeError
    // from deep inside the engine or a bare "unknown rule type" run later.
    for (const [index, rule] of config.rules.entries()) {
      if (rule === null || typeof rule !== 'object' || Array.isArray(rule)) {
        throw new Error(`${candidate}: rule ${index + 1} is not an object, so it has no "type"`)
      }
      if (typeof rule.type !== 'string') throw new Error(`${candidate}: every rule needs a "type" (rule ${index + 1} has none)`)
      if (!ruleTypes.includes(rule.type)) {
        throw new Error(`${candidate}: unknown rule type ${JSON.stringify(rule.type)} in rule ${index + 1}; known types are ${ruleTypes.join(', ')}`)
      }
    }
    return { path: candidate, config }
  }
  throw new Error(`no checks file in ${root} (looked for ${configNames.join(', ')})`)
}

/**
 * Run a project's declared checks.
 * @param {string} root
 * @param {{config?: string, only?: string[], update?: boolean, configNames?: string[],
 *   ruleTypes?: string[], handlers?: object}} [options]
 * @returns {Promise<{ok: boolean, target: string, source: string, summary: object, checks: object[]}>}
 */
export async function runProjectChecks(root, options = {}) {
  const target = resolve(root)
  const { path, config } = await loadChecks(target, options.config, options)
  const only = Array.isArray(options.only) && options.only.length > 0 ? new Set(options.only) : undefined
  const rules = only === undefined
    ? config.rules
    : config.rules.filter(rule => only.has(rule.id ?? rule.type))

  const result = await runRules(target, rules, {}, { update: options.update === true, handlers: options.handlers })
  return { ...result, target, source: path, ran: rules.length, declared: config.rules.length }
}

export { RULE_TYPES } from './rule-types.js'
