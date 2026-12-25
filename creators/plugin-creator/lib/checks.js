/**
 * DSH project checks: the common runner with the DSH config names, rule
 * vocabulary and DSH rule handlers registered.
 */

import { loadChecks as loadCommonChecks, runProjectChecks as runCommonChecks } from '@morning-start/dsh-factory-sdk/common/checks'
import { RULE_TYPES } from './rule-types.js'
import { RULE_HANDLERS } from './rules.js'

const CONFIG_NAMES = ['checks.json', 'dsh-checks.json']

/**
 * Load a project's checks file.
 * @param {string} root - the project directory.
 * @param {string} [configPath] - an explicit file, instead of the conventional names.
 */
export async function loadChecks(root, configPath) {
  return loadCommonChecks(root, configPath, { configNames: CONFIG_NAMES, ruleTypes: RULE_TYPES })
}

/**
 * Run a project's declared checks.
 * @returns {Promise<{ok: boolean, target: string, source: string, summary: object, checks: object[]}>}
 */
export async function runProjectChecks(root, options = {}) {
  return runCommonChecks(root, {
    ...options,
    configNames: options.configNames ?? CONFIG_NAMES,
    ruleTypes: RULE_TYPES,
    handlers: { ...RULE_HANDLERS, ...(options.handlers ?? {}) },
  })
}

export { RULE_TYPES } from './rule-types.js'
