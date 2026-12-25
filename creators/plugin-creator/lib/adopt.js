/**
 * Product wrapper over the DSH bundle scheme adoption vocabulary. This supplies
 * the bundle scheme's product assets so existing tools and scripts keep their
 * defaults.
 */

import * as engine from './adopt-engine.js'
import { PRESET_PATCH, TEMPLATE_DIR, WORKFLOW_MARKER, WORKFLOW_TEMPLATE } from './bundle-assets.js'

const assets = {
  templateDir: TEMPLATE_DIR,
  presetSource: PRESET_PATCH,
  workflowTemplate: WORKFLOW_TEMPLATE,
  workflowMarker: WORKFLOW_MARKER,
}

export { workingTreeState } from './adopt-engine.js'

export async function auditProject(directory, options = {}) {
  return engine.auditProject(directory, { ...assets, ...options })
}

export async function planAdoption(directory, audit, options = {}) {
  return engine.planAdoption(directory, audit, { ...assets, ...options })
}

export async function applyAdoption(directory, plan, options = {}) {
  return engine.applyAdoption(directory, plan, { ...assets, ...options })
}

export async function adopt(directory, options = {}) {
  return engine.adopt(directory, { ...assets, ...options })
}
