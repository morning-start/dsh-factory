/**
 * Thin wrapper: the conformance engine lives in the SDK. This supplies the DSH
 * bundle scheme's product assets (template directory, workflow template and
 * marker, shipped preset source) so existing tools and scripts keep their
 * defaults.
 */

import * as sdk from '@morning-start/dsh-factory-sdk/workflow/conform'
import { PRESET_PATCH, TEMPLATE_DIR, WORKFLOW_MARKER, WORKFLOW_TEMPLATE } from './bundle-assets.js'

const assets = {
  templateDir: TEMPLATE_DIR,
  presetSource: PRESET_PATCH,
  workflowTemplate: WORKFLOW_TEMPLATE,
  workflowMarker: WORKFLOW_MARKER,
}

export function workingTreeState(directory) {
  return sdk.workingTreeState(directory)
}

export function detectShape(directory, manifest) {
  return sdk.detectShape(directory, manifest)
}

export async function auditConformance(directory, options = {}) {
  return sdk.auditConformance(directory, { ...assets, ...options })
}

export function planConformance(audit) {
  return sdk.planConformance(audit)
}

export async function applyConformance(plan, options = {}) {
  return sdk.applyConformance(plan, { ...assets, ...options })
}

export async function conform(directory, options = {}) {
  return sdk.conform(directory, { ...assets, ...options })
}

export function mergeChecks(raw, rules, standard) {
  return sdk.mergeChecks(raw, rules, standard)
}

export function setStandardField(raw, standard) {
  return sdk.setStandardField(raw, standard)
}

export function renderWorkflow(templatePath = WORKFLOW_TEMPLATE) {
  return sdk.renderWorkflow(templatePath)
}

export function insertField(source, key, value) {
  return sdk.insertField(source, key, value)
}
