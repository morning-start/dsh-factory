/**
 * Product wrapper over the DSH bundle scheme conformance engine. This supplies
 * the bundle scheme's product assets (template directory, workflow template and
 * marker, shipped preset source) so existing tools and scripts keep their
 * defaults.
 */

import * as engine from './conform-engine.js'
import { PRESET_PATCH, TEMPLATE_DIR, WORKFLOW_MARKER, WORKFLOW_TEMPLATE } from './bundle-assets.js'

const assets = {
  templateDir: TEMPLATE_DIR,
  presetSource: PRESET_PATCH,
  workflowTemplate: WORKFLOW_TEMPLATE,
  workflowMarker: WORKFLOW_MARKER,
}

export function workingTreeState(directory) {
  return engine.workingTreeState(directory)
}

export function detectShape(directory, manifest) {
  return engine.detectShape(directory, manifest)
}

export async function auditConformance(directory, options = {}) {
  return engine.auditConformance(directory, { ...assets, ...options })
}

export function planConformance(audit) {
  return engine.planConformance(audit)
}

export async function applyConformance(plan, options = {}) {
  return engine.applyConformance(plan, { ...assets, ...options })
}

export async function conform(directory, options = {}) {
  return engine.conform(directory, { ...assets, ...options })
}

export function mergeChecks(raw, rules, standard) {
  return engine.mergeChecks(raw, rules, standard)
}

export function setStandardField(raw, standard) {
  return engine.setStandardField(raw, standard)
}

export function renderWorkflow(templatePath = WORKFLOW_TEMPLATE) {
  return engine.renderWorkflow(templatePath)
}

export function insertField(source, key, value) {
  return engine.insertField(source, key, value)
}
