import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CONTRACT_VERSION,
  ContractError,
  isSharedKey,
  isContractVersionSupported,
  qualifyKey,
  sharedKeyName,
  validateManifest,
} from '../dist/contract/index.js'

function manifest(overrides = {}) {
  return {
    id: 'dsh.example.demo',
    version: '0.1.0',
    displayName: 'Demo Creator',
    requires: ['tools', 'config'],
    configSchema: value => value ?? {},
    contractVersion: CONTRACT_VERSION,
    ...overrides,
  }
}

test('validateManifest accepts a well-formed manifest and fills nothing in', () => {
  const value = manifest()
  const result = validateManifest(value)
  assert.deepEqual(result, { ok: true, errors: [] })
  assert.equal(value.priority, undefined)
})

test('validateManifest reports every problem instead of stopping at the first', () => {
  const result = validateManifest({
    id: 'Not Namespaced',
    version: '1.0',
    displayName: '   ',
    requires: ['tools', 'tools', 'magic'],
    optional: ['tools'],
    shared: ['Bad Name', 'ok', 'ok'],
    configSchema: { not: 'callable' },
    priority: Number.NaN,
    contractVersion: '2.0',
  })
  assert.equal(result.ok, false)
  assert.match(result.errors.join('\n'), /id must be lowercase namespaced/)
  assert.match(result.errors.join('\n'), /version must be a semantic version/)
  assert.match(result.errors.join('\n'), /displayName must be a non-empty string/)
  assert.match(result.errors.join('\n'), /unknown capability "magic"/)
  assert.match(result.errors.join('\n'), /requires lists "tools" more than once/)
  assert.match(result.errors.join('\n'), /listed in both requires and optional/)
  assert.match(result.errors.join('\n'), /shared contains invalid resource name "Bad Name"/)
  assert.match(result.errors.join('\n'), /shared lists "ok" more than once/)
  assert.match(result.errors.join('\n'), /configSchema must be a callable schema/)
  assert.match(result.errors.join('\n'), /priority must be a finite number/)
  assert.match(result.errors.join('\n'), /contractVersion must be a supported/)
})

test('validateManifest rejects non-objects, bad ids, bad outputKind, bad version', () => {
  for (const value of [null, undefined, 'x', 42, []]) {
    assert.equal(validateManifest(value).ok, false)
  }
  assert.equal(validateManifest(manifest({ id: 'demo' })).ok, false, 'id must be namespaced')
  assert.equal(validateManifest(manifest({ id: 'dsh.example.demo' })).ok, true)
  assert.equal(validateManifest(manifest({ outputKind: 'nonsense' })).ok, false)
  assert.equal(validateManifest(manifest({ outputKind: 'tool' })).ok, true)
  assert.equal(validateManifest(manifest({ version: '1.0' })).ok, false)
  assert.equal(validateManifest(manifest({ version: '1.0.0-beta.1' })).ok, true)
  assert.equal(validateManifest(manifest({ requires: 'tools' })).ok, false)
})

test('isContractVersionSupported is major-based', () => {
  assert.equal(isContractVersionSupported('1.0'), true)
  assert.equal(isContractVersionSupported('1.3'), true)
  assert.equal(isContractVersionSupported('2.0'), false)
  assert.equal(isContractVersionSupported(undefined), false)
})

test('qualifyKey namespaces private keys and leaves shared keys alone', () => {
  assert.equal(qualifyKey('dsh.example.demo', 'config'), 'dsh.example.demo:config')
  assert.equal(qualifyKey('dsh.example.demo', 'nested/key'), 'dsh.example.demo:nested/key')
  assert.equal(qualifyKey('dsh.example.demo', 'shared:notes'), 'shared:notes')
  assert.equal(isSharedKey('shared:notes'), true)
  assert.equal(isSharedKey('notes'), false)
  assert.equal(sharedKeyName('shared:notes'), 'notes')
  assert.equal(sharedKeyName('shared:'), undefined)
  assert.equal(sharedKeyName('notes'), undefined)
})

test('qualifyKey throws ContractError with a code on bad input', () => {
  assert.throws(() => qualifyKey('', 'config'), error => error instanceof ContractError && error.code === 'INVALID_CREATOR_ID')
  assert.throws(() => qualifyKey('dsh.example.demo', ''), error => error instanceof ContractError && error.code === 'INVALID_KEY')
  assert.throws(() => qualifyKey('dsh.example.demo', 'shared:'), error => error instanceof ContractError && error.code === 'INVALID_KEY')
})
