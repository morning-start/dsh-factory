/**
 * Thin wrapper: the adoption vocabulary lives in the SDK. This supplies the DSH
 * bundle scheme's product assets so existing tools and scripts keep their
 * defaults.
 */

import * as sdk from '@morning-start/dsh-factory-sdk/workflow/adopt'
import { PRESET_PATCH, TEMPLATE_DIR, WORKFLOW_MARKER, WORKFLOW_TEMPLATE } from './bundle-assets.js'

const assets = {
  templateDir: TEMPLATE_DIR,
  presetSource: PRESET_PATCH,
  workflowTemplate: WORKFLOW_TEMPLATE,
  workflowMarker: WORKFLOW_MARKER,
}

export { workingTreeState } from '@morning-start/dsh-factory-sdk/workflow/adopt'

export async function auditProject(directory, options = {}) {
  return sdk.auditProject(directory, { ...assets, ...options })
}

export async function planAdoption(directory, audit, options = {}) {
  return sdk.planAdoption(directory, audit, { ...assets, ...options })
}

export async function applyAdoption(directory, plan, options = {}) {
  return sdk.applyAdoption(directory, plan, { ...assets, ...options })
}

export async function adopt(directory, options = {}) {
  return sdk.adopt(directory, { ...assets, ...options })
}
