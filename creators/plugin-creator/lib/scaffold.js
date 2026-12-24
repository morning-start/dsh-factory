/**
 * Thin wrapper: the bundle engine lives in the SDK. This supplies the DSH
 * bundle scheme's product assets (template directory + shipped preset source)
 * so existing tools and scripts keep their defaults.
 */

import * as sdk from '@morning-start/dsh-factory-sdk/workflow/scaffold'
import { PRESET_PATCH, TEMPLATE_DIR } from './bundle-assets.js'

export const DEFAULT_TEMPLATE_DIR = TEMPLATE_DIR

export async function bundleRecipe(directory = DEFAULT_TEMPLATE_DIR) {
  return sdk.bundleRecipe(directory)
}

export async function scaffold(options) {
  if (options === null || typeof options !== 'object') return sdk.scaffold(options)
  return sdk.scaffold({
    presetSource: PRESET_PATCH,
    ...options,
    recipe: options.recipe === undefined ? TEMPLATE_DIR : options.recipe,
  })
}
