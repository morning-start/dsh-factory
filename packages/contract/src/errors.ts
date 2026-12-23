/** Closed set of error codes thrown by the contract package itself. */
export type ContractErrorCode =
  | 'INVALID_MANIFEST'
  | 'INVALID_KEY'
  | 'INVALID_CREATOR_ID'
  | 'UNSUPPORTED_CONTRACT_VERSION'

export class ContractError extends Error {
  constructor(
    readonly code: ContractErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'ContractError'
  }
}
