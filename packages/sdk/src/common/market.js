/**
 * Market-entry mechanics shared by any marketplace that lists GitHub
 * repositories as YAML files.
 *
 * Only the mechanism lives here: how a repository URL becomes the entry's
 * filename, how an entry is rendered as YAML, and how scalars are quoted. The
 * fields a given marketplace accepts, its category list and its validation
 * rules are product data supplied by the caller.
 */

/** The filename a GitHub entry URL derives: `owner__repo.yml`, with `--path` for subdirectories. */
export function entrySlug(url) {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)(?:\/tree\/[^/]+\/(.+))?$/.exec(String(url))
  if (match === null) return undefined
  const [, owner, repo, subdirectory] = match
  const base = `${owner}__${repo}`
  return subdirectory === undefined ? `${base}.yml` : `${base}--${subdirectory.replace(/\//g, '-')}.yml`
}

/**
 * Render a market entry as YAML.
 *
 * @param {object} entry
 * @param {{ fieldOrder?: string[], nested?: Set<string> | string[] }} [options]
 *        `fieldOrder` fixes the top-level order (default: insertion order);
 *        `nested` names fields whose object values render as indented maps
 *        (default: every plain object).
 */
export function renderEntry(entry, options = {}) {
  const nested = options.nested === undefined
    ? undefined
    : new Set(options.nested)
  const fieldOrder = options.fieldOrder ?? Object.keys(entry)
  const lines = []
  for (const field of fieldOrder) {
    const value = entry[field]
    if (value === undefined) continue
    if (isPlainObject(value) && (nested === undefined || nested.has(field))) {
      lines.push(`${field}:`)
      for (const [key, child] of Object.entries(value)) {
        if (child === undefined) continue
        // Nested strings are always quoted: a nested map is read as data, and
        // punctuation such as ": " would otherwise change its YAML shape.
        lines.push(`  ${key}: ${typeof child === 'string' ? quote(child) : child}`)
      }
      continue
    }
    lines.push(`${field}: ${needsQuote(value) ? quote(value) : value}`)
  }
  return `${lines.join('\n')}\n`
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Plain scalars stay plain where they read unambiguously; everything else is quoted. */
export function needsQuote(value) {
  const text = String(value)
  return /^[\s'"[\]{}#&*!|>%@`-]/.test(text)
    || /:\s/.test(text)
    || /\s#/.test(text)
    || /[\s]$/.test(text)
}

/** Single-quote a scalar for YAML (doubling embedded quotes). */
export function quote(value) {
  return `'${String(value).replace(/'/g, "''")}'`
}
