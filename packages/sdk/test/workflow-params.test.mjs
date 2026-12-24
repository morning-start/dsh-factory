import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bundleRecipe, scaffold } from '../dist/workflow/scaffold.js'
import { renderWorkflow } from '../dist/workflow/conform.js'
import { githubSlug, handleRepo } from '../dist/workflow/repo.js'

const roots = []
function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'factory-workflow-params-'))
  roots.push(dir)
  return dir
}
test.after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true })
})

test('the bundle scheme no longer bakes in a template directory: callers name the recipe', async () => {
  await assert.rejects(bundleRecipe(undefined), /a recipe directory is required/)
  await assert.rejects(scaffold({ dest: 'x' }), /options\.recipe \(the bundle recipe directory\) is required/)
})

test('the workflow renderer no longer bakes in a template path: callers name it', () => {
  assert.throws(() => renderWorkflow(), /a template path is required/)
  const dir = fresh()
  const template = join(dir, 'workflow.tpl')
  writeFileSync(template, 'run: $\\{{ version }}\n')
  assert.equal(renderWorkflow(template), 'run: ${{ version }}\n')
})

test('handleRepo works generically and takes a product topic', () => {
  const dir = fresh()
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: '@scope/example',
    version: '0.1.0',
    description: 'An example',
    repository: { type: 'git', url: 'git+https://github.com/OWNER/REPO.git' },
  }))
  const log = []
  const run = (command, args) => {
    log.push(`${command} ${args.join(' ')}`)
    if (command === 'gh' && args[0] === 'api') return 'octo'
    if (command === 'git' && args[0] === 'rev-parse') throw new Error('not a git repository')
    return ''
  }
  const result = handleRepo({ dir, topic: 'my-plugin-topic', run })
  assert.equal(result.repo, 'octo/example')
  assert.equal(result.topic, 'my-plugin-topic')
  assert.ok(log.includes('gh repo edit octo/example --add-topic my-plugin-topic --description An example'))
  const saved = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  assert.equal(saved.repository.url, 'git+https://github.com/octo/example.git')
})

test('handleRepo defaults to the DSH plugin-market topic and githubSlug reads every GitHub form', () => {
  const dir = fresh()
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'example', version: '0.1.0' }))
  const log = []
  const result = handleRepo({
    dir,
    run: (command, args) => {
      log.push(`${command} ${args.join(' ')}`)
      if (command === 'gh' && args[0] === 'api') return 'octo'
      if (command === 'git' && args[0] === 'rev-parse') throw new Error('not a git repository')
      return ''
    },
  })
  assert.equal(result.topic, 'dsh-plugin')
  assert.ok(log.some(line => line.endsWith('--add-topic dsh-plugin')))

  assert.equal(githubSlug('https://github.com/octo/plugin.git'), 'octo/plugin')
  assert.equal(githubSlug('git+https://github.com/octo/plugin.git'), 'octo/plugin')
  assert.equal(githubSlug('ssh://git@github.com/octo/plugin.git'), 'octo/plugin')
  assert.equal(githubSlug('https://gitlab.com/octo/plugin.git'), null)
})
