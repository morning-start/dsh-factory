#!/usr/bin/env node
/**
 * Generate the machine-readable contract of this bundle's tools.
 *
 *   node scripts/gen-tools-contract.mjs            # print to stdout
 *   node scripts/gen-tools-contract.mjs --write    # write docs/contracts/tools.json
 *
 * The contract is what a consumer can rely on: each tool's name, description,
 * parameter schema, and required fields — as the Host would see them. It is
 * committed, so a change to a tool shows up as a diff, and `checks.json` runs
 * this generator to prove the committed copy is not stale.
 *
 * On the DSH Factory Creator contract the tool definitions are registered by
 * the exported `activateCreator` on a CreatorContext. The SDK's `createMockContext`
 * applies the same namespace rules as a real host, so the names below are the
 * qualified ones the model sees (`<creatorId>.<bare name>`).
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMockContext } from '@morning-start/dsh-factory-sdk/testing'
import { activateCreator, manifest } from '../tools/index.js'

const repo = fileURLToPath(new URL('..', import.meta.url))
const target = join(repo, 'docs', 'contracts', 'tools.json')

const creatorCtx = createMockContext(manifest)
await activateCreator(creatorCtx)

const tools = [...creatorCtx.mock.tools.values()]
  .sort((left, right) => left.name.localeCompare(right.name))
  .map(definition => ({
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters,
    output: definition.output?.schema,
  }))

const contract = {
  generatedBy: 'scripts/gen-tools-contract.mjs',
  note: 'Generated from tools/index.js. Do not edit by hand; run the generator and commit the diff.',
  count: tools.length,
  tools,
}

const content = `${JSON.stringify(contract, null, 2)}\n`

if (process.argv.includes('--write')) {
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content, 'utf8')
  console.log(`wrote ${target}`)
} else {
  process.stdout.write(content)
}
