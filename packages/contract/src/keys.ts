import { ContractError } from './errors.js'

/** Prefix that marks a resource key as shared across Creators. */
export const SHARED_PREFIX = 'shared:'

export function isSharedKey(key: string): boolean {
  return key.startsWith(SHARED_PREFIX)
}

/**
 * Read the shared resource name from a `shared:<name>` key.
 * Returns undefined for a private key or an empty shared name.
 */
export function sharedKeyName(key: string): string | undefined {
  if (!isSharedKey(key)) return undefined
  const name = key.slice(SHARED_PREFIX.length)
  return name.length === 0 ? undefined : name
}

/**
 * Qualify a resource key with its Creator namespace.
 *
 * - a private key `config` → `<creatorId>:config`
 * - a shared key `shared:notes` is returned unchanged; the host checks
 *   `manifest.shared` before queueing it
 *
 * Throws `ContractError` (`INVALID_CREATOR_ID` / `INVALID_KEY`) on bad input.
 */
export function qualifyKey(creatorId: string, key: string): string {
  if (typeof creatorId !== 'string' || creatorId.length === 0) {
    throw new ContractError('INVALID_CREATOR_ID', 'creatorId must be a non-empty string')
  }
  if (typeof key !== 'string' || key.length === 0) {
    throw new ContractError('INVALID_KEY', 'resource key must be a non-empty string')
  }
  if (key.startsWith(SHARED_PREFIX)) {
    if (sharedKeyName(key) === undefined) {
      throw new ContractError('INVALID_KEY', 'shared resource key must have a name after "shared:"')
    }
    return key
  }
  return `${creatorId}:${key}`
}
