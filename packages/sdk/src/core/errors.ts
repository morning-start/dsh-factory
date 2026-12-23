/**
 * Closed set of error codes thrown by the orchestration core.
 * Contract-level (manifest/key) errors come from the `./contract` subpath of this package.
 */
export type CoreErrorCode =
  | 'QUEUE_TIMEOUT'
  | 'QUEUE_NESTED'
  | 'CAPABILITY_NOT_DECLARED'
  | 'CAPABILITY_UNAVAILABLE'
  | 'SHARED_RESOURCE_NOT_ALLOWED'
  | 'TOOL_NAME_INVALID'
  | 'TOOL_NOT_REGISTERED'
  | 'HOST_CONTRACT'

export class FactoryError extends Error {
  constructor(
    readonly code: CoreErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'FactoryError'
  }
}
