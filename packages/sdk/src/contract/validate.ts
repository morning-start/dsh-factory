import { CAPABILITIES, OUTPUT_KINDS } from './types.js'
import { isContractVersionSupported } from './version.js'

/** `dsh.<domain>.<name>`: lowercase, digits allowed, segments separated by dots. */
export const CREATOR_ID_PATTERN = /^[a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+$/

/** Semantic version, optional prerelease/build parts. */
export const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

/** Shared resource names, without the `shared:` prefix. */
export const SHARED_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/

export interface ManifestValidation {
  ok: boolean
  errors: string[]
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

/**
 * Validate an arbitrary value as a Creator manifest. Pure: returns every
 * problem found instead of throwing at the first one. A Creator that needs to
 * debug its own manifest can print `result.errors` directly.
 */
export function validateManifest(value: unknown): ManifestValidation {
  const errors: string[] = []
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, errors: ['manifest must be an object'] }
  }
  const manifest = value as Record<string, unknown>

  if (typeof manifest.id !== 'string' || manifest.id.length === 0) {
    errors.push('id must be a non-empty string')
  } else if (!CREATOR_ID_PATTERN.test(manifest.id)) {
    errors.push(
      'id must be lowercase namespaced form like "dsh.domain.name" (letters, digits, hyphens; at least one dot)',
    )
  }

  if (typeof manifest.version !== 'string' || !SEMVER_PATTERN.test(manifest.version)) {
    errors.push('version must be a semantic version string like "0.1.0"')
  }

  if (typeof manifest.displayName !== 'string' || manifest.displayName.trim().length === 0) {
    errors.push('displayName must be a non-empty string')
  }

  if (manifest.description !== undefined && typeof manifest.description !== 'string') {
    errors.push('description must be a string when present')
  }

  if (manifest.outputKind !== undefined) {
    if (typeof manifest.outputKind !== 'string' || !OUTPUT_KINDS.includes(manifest.outputKind as (typeof OUTPUT_KINDS)[number])) {
      errors.push(`outputKind must be one of: ${OUTPUT_KINDS.join(', ')}`)
    }
  }

  if (!Array.isArray(manifest.requires)) {
    errors.push('requires must be an array of capability names')
  } else {
    const seen = new Set<string>()
    for (const capability of manifest.requires) {
      if (typeof capability !== 'string' || !CAPABILITIES.includes(capability as (typeof CAPABILITIES)[number])) {
        errors.push(`requires contains unknown capability "${String(capability)}" (allowed: ${CAPABILITIES.join(', ')})`)
        continue
      }
      if (seen.has(capability)) errors.push(`requires lists "${capability}" more than once`)
      seen.add(capability)
    }
  }

  if (manifest.optional !== undefined) {
    if (!Array.isArray(manifest.optional)) {
      errors.push('optional must be an array of capability names when present')
    } else {
      const seen = new Set<string>()
      const required = new Set(Array.isArray(manifest.requires) ? manifest.requires : [])
      for (const capability of manifest.optional) {
        if (typeof capability !== 'string' || !CAPABILITIES.includes(capability as (typeof CAPABILITIES)[number])) {
          errors.push(`optional contains unknown capability "${String(capability)}" (allowed: ${CAPABILITIES.join(', ')})`)
          continue
        }
        if (seen.has(capability)) errors.push(`optional lists "${capability}" more than once`)
        if (required.has(capability)) errors.push(`capability "${capability}" is listed in both requires and optional`)
        seen.add(capability)
      }
    }
  }

  if (manifest.shared !== undefined) {
    if (!isStringArray(manifest.shared)) {
      errors.push('shared must be an array of shared resource names when present')
    } else {
      const seen = new Set<string>()
      for (const name of manifest.shared) {
        if (!SHARED_NAME_PATTERN.test(name)) {
          errors.push(`shared contains invalid resource name "${name}" (use letters, digits, ".", "_", "-")`)
          continue
        }
        if (seen.has(name)) errors.push(`shared lists "${name}" more than once`)
        seen.add(name)
      }
    }
  }

  if (typeof manifest.configSchema !== 'function') {
    errors.push('configSchema must be a callable schema (for example a Schemastery schema)')
  }

  if (manifest.priority !== undefined && (typeof manifest.priority !== 'number' || !Number.isFinite(manifest.priority))) {
    errors.push('priority must be a finite number when present')
  }

  if (manifest.contractVersion === undefined) {
    errors.push('contractVersion is required')
  } else if (typeof manifest.contractVersion !== 'string' || !isContractVersionSupported(manifest.contractVersion)) {
    errors.push('contractVersion must be a supported contract version (this package speaks 1.x)')
  }

  return { ok: errors.length === 0, errors }
}
