/** `dsh_project_check` and `dsh_plugin_check`: structure, privacy, and the project's own declared rules. */

import { inspectBundle } from '../lib/bundle-check.js'
import { RULE_TYPES, runProjectChecks } from '../lib/checks.js'
import { renderCheck } from './shared.js'
import { join } from 'node:path'
import { createReport, formatFindings } from '@morning-start/dsh-factory-sdk/report'
import { checkCreatorPackage } from '@morning-start/dsh-factory-sdk/testing'

export const projectCheck = {
  name: 'dsh_project_check',
  description:
    'Run the checks a project declares in checks.json (or dsh-checks.json). Rule types: doc-links (relative markdown links resolve), locale-parity (locale files carry the same keys), import-boundary (a layered source tree must not import outward, reach for host modules from an inner layer, or pull in packages where it should not), no-console, file-exists / file-absent / files-listed / placeholder-free / json-field / frontmatter-name. Read-only; every rule reports pass/warn/fail instead of stopping at the first problem.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Project directory holding the checks file. Absolute.' },
      config: { type: 'string', description: 'An explicit checks file, instead of checks.json at the project root.' },
      only: {
        type: 'array',
        items: { type: 'string' },
        description: 'Run only these rule ids (or types). Useful while fixing one group.',
      },
      update: {
        type: 'boolean',
        description: 'Regenerate contract files (contract-drift rules) instead of only reporting drift. Writes files; pass it only when the diff is expected.',
      },
    },
    required: ['path'],
  },
  output: {
    schema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        target: { type: 'string' },
        source: { type: 'string', description: 'The checks file that was used.' },
        summary: {
          type: 'object',
          properties: {
            pass: { type: 'integer' },
            warn: { type: 'integer' },
            fail: { type: 'integer' },
          },
          required: ['pass', 'warn', 'fail'],
        },
        checks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              status: { type: 'string', enum: ['pass', 'warn', 'fail'] },
              message: { type: 'string' },
            },
            required: ['id', 'status', 'message'],
          },
        },
      },
      required: ['ok', 'target', 'source', 'summary', 'checks'],
    },
    render: (_args, value) => [{ type: 'text', text: renderProjectChecks(value) }],
  },
  async execute(args) {
    const result = await runProjectChecks(String(args.path), {
      config: args.config === undefined ? undefined : String(args.config),
      only: Array.isArray(args.only) ? args.only.map(String) : undefined,
      update: args.update === true,
    })
    // `ok`, `summary` and `checks` come from the shared report shape, so a tool
    // result and a plain SDK consumer speak the same vocabulary.
    const report = createReport(result.checks)
    return { ...result, ok: report.ok, summary: report.summary, checks: report.findings }
  },
}

export function renderProjectChecks(value) {
  const lines = [`${value.target} — ${value.summary.pass} pass, ${value.summary.warn} warn, ${value.summary.fail} fail`]
  lines.push(`checks: ${value.source}`)
  for (const line of formatFindings(value.checks)) lines.push(line)
  if (value.summary.fail === 0) lines.push('Every declared check passed.')
  return lines.join('\n')
}

/**
 * Read-only structural check of a bundle directory.
 *
 * Every finding is a line of the result instead of a thrown error, so one broken
 * bundle still reports the checks that do pass.
 */

export const pluginCheck = {
  name: 'dsh_plugin_check',
  description:
    'Check a DSH bundle directory for the structural problems that make installation, activation, or display fail: manifest fields, the declared bundle patch, exported locale and icon resources, the entry module, declared detail documents, and the packaged file whitelist. When the package declares @morning-start/dsh-factory-sdk, it also imports an exported Creator entry (manifest + activateCreator) and runs the Creator conformance check: manifest validity, activation on a mock context, and idempotent deactivate. Never writes; the conformance step executes the package\'s exported Creator module.',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'Absolute path to the bundle package directory (the folder holding package.json).',
      },
    },
    required: ['path'],
  },
  output: {
    schema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean', description: 'True when no check failed.' },
        target: { type: 'string' },
        summary: {
          type: 'object',
          properties: {
            pass: { type: 'integer' },
            warn: { type: 'integer' },
            fail: { type: 'integer' },
          },
          required: ['pass', 'warn', 'fail'],
        },
        checks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              status: { type: 'string', enum: ['pass', 'warn', 'fail'] },
              message: { type: 'string' },
            },
            required: ['id', 'status', 'message'],
          },
        },
      },
      required: ['ok', 'target', 'summary', 'checks'],
    },
    render: (_args, value) => [{ type: 'text', text: renderCheck(value) }],
  },
  async execute(args) {
    const directory = String(args.path)
    const report = await inspectBundle(directory)
    const conformance = await checkCreatorPackage(directory)
    if (!conformance.applicable) return report
    const checks = [
      ...report.checks.filter(check => check.id !== 'creator:conformance'),
      {
        id: 'creator:conformance',
        status: conformance.ok ? 'pass' : 'fail',
        message: conformance.ok
          ? `Creator conformance passed (entry ${conformance.entry ?? '?'}, ${conformance.tools.length} tool(s)): manifest valid, activation succeeded, deactivate is idempotent`
          : `Creator conformance failed: ${conformance.problems.join('; ')}`,
      },
    ]
    const built = createReport(checks)
    return { target: report.target, ok: built.ok, summary: built.summary, checks: built.findings }
  },
}
