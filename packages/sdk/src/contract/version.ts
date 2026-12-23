import { CONTRACT_VERSION } from './types.js'

/** Major version of the contract this build implements. */
export const SUPPORTED_CONTRACT_MAJOR = Number.parseInt(CONTRACT_VERSION.split('.')[0] ?? '', 10)

function majorOf(version: string): number | undefined {
  const match = /^(\d+)\.(\d+)$/.exec(version)
  return match ? Number.parseInt(match[1] ?? '', 10) : undefined
}

/** True when `version` (e.g. "1.0", "1.3") shares this build's major. */
export function isContractVersionSupported(version: unknown): boolean {
  return typeof version === 'string' && majorOf(version) === SUPPORTED_CONTRACT_MAJOR
}
