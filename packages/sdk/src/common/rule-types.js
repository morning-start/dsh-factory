/**
 * The rule types the common rule engine implements itself.
 *
 * Product-specific rule types (a host manifest shape, a plugin template
 * contract, an error-card format) are registered as handlers by the class SDK
 * and are not listed here.
 */
export const RULE_TYPES = [
  'doc-links',
  'contract-drift',
  'locale-parity',
  'import-boundary',
  'no-console',
  'file-exists',
  'file-absent',
  'file-contains',
  'files-listed',
  'placeholder-free',
  'json-field',
  'frontmatter-name',
  'suite-registered',
  'phantom-command',
]
