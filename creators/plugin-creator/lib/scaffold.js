/**
 * Product wrapper over the DSH bundle scheme engine. This supplies the bundle
 * scheme's product assets (template directory + shipped preset source) so
 * existing tools and scripts keep their defaults.
 */

import * as engine from './scaffold-engine.js'
import { PRESET_PATCH, TEMPLATE_DIR } from './bundle-assets.js'

export const DEFAULT_TEMPLATE_DIR = TEMPLATE_DIR

export async function bundleRecipe(directory = DEFAULT_TEMPLATE_DIR) {
  return engine.bundleRecipe(directory)
}

export async function scaffold(options) {
  if (options === null || typeof options !== 'object') return engine.scaffold(options)
  return engine.scaffold({
    presetSource: PRESET_PATCH,
    ...options,
    recipe: options.recipe === undefined ? TEMPLATE_DIR : options.recipe,
  })
}
