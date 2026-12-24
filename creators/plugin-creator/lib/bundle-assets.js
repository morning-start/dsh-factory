/**
 * Product assets of the DSH bundle scheme.
 *
 * The SDK owns the scheme's engines (scaffold / standard / conform / adopt) but
 * not these files: the bundle templates, the package's cordis.patch.yml (whose
 * shipped preset block a preset-scoped skeleton restates), and the release
 * workflow template + its ownership marker. This wrapper-side module names them
 * so the creator's tools and scripts keep their defaults.
 */

import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))

export const TEMPLATE_DIR = join(packageRoot, 'templates', 'bundle')
export const PRESET_PATCH = join(packageRoot, 'cordis.patch.yml')
export const WORKFLOW_TEMPLATE = join(packageRoot, 'templates', 'bundle', 'github-release.yml.tpl')
export const WORKFLOW_MARKER = 'dsh-plugin-creator:generated'
