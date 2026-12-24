import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createReport,
  failuresOf,
  formatFinding,
  formatFindings,
  summarizeFindings,
} from '../dist/report.js'

const findings = [
  { id: 'docs:links', status: 'pass', message: '3 files, none broken' },
  { id: 'locale:parity', status: 'warn', message: 'en has an extra key', file: 'locale/en.json' },
  { id: 'contract:tools', status: 'fail', message: 'docs/contracts/tools.json drifted', file: 'docs/contracts/tools.json', line: 12 },
]

test('createReport counts findings and sets ok from failures only', () => {
  const report = createReport(findings)
  assert.deepEqual(report.summary, { pass: 1, warn: 1, fail: 1 })
  assert.equal(report.ok, false)
  assert.equal(createReport(findings.slice(0, 2)).ok, true)
  assert.equal(createReport([]).ok, true)
  assert.deepEqual(summarizeFindings([]), { pass: 0, warn: 0, fail: 0 })
})

test('failuresOf returns only failing findings in order', () => {
  assert.deepEqual(failuresOf({ findings }).map(finding => finding.id), ['contract:tools'])
})

test('formatFinding prints status, id, message and an optional location', () => {
  assert.equal(formatFinding(findings[0]), 'PASS docs:links: 3 files, none broken')
  assert.equal(
    formatFinding(findings[2]),
    'FAIL contract:tools: docs/contracts/tools.json drifted (docs/contracts/tools.json:12)',
  )
  assert.equal(formatFinding(findings[1]), 'WARN locale:parity: en has an extra key (locale/en.json)')
})

test('formatFindings skips passing findings', () => {
  const lines = formatFindings(findings)
  assert.equal(lines.length, 2)
  assert.ok(lines.every(line => !line.startsWith('PASS')))
})
