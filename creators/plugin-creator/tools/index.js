/**
 * Preset-scoped half of `@morning-start/dsh-plugin-creator`, piloted on the
 * DSH Factory Creator contract.
 *
 * The bundle patch mounts this row inside the Creator-mode preset only, so the
 * Creator and every tool it registers live in that preset's scope. The tools
 * themselves live one per file next to it:
 *
 *   guard.js    the install guard (not a tool — it refuses installs)
 *   check.js    dsh_project_check, dsh_plugin_check
 *   adopt.js    dsh_plugin_adopt
 *   new.js      dsh_plugin_new
 *   release.js  dsh_plugin_release
 *   repo.js     dsh_repo
 *   ui.js       dsh_plugin_ui
 *   sandbox.js  dsh_sandbox
 *   shared.js   helpers more than one tool needs
 *
 * The export shape is the one `defineCreatorPlugin` returns: name / Config /
 * inject / apply. Re-exporting `inject` is required — Cordis waits for the
 * `tools` service before calling `apply`.
 *
 * With `@morning-start/dsh-factory` installed, this Creator registers there and
 * shares its queue and registry. Without it, the SDK runs the same contract
 * locally for this Creator alone.
 */

import { defineCreatorPlugin } from '@morning-start/dsh-factory-sdk'
import { adoptTool } from './adopt.js'
import { pluginCheck, projectCheck } from './check.js'
import { localInstallGuard, sessionDirectory } from './guard.js'
import { pluginNew } from './new.js'
import { releaseTool } from './release.js'
import { repoTool } from './repo.js'
import { sandboxTool } from './sandbox.js'
import { uiTool } from './ui.js'

export const manifest = {
  id: 'dsh.plugin-creator',
  version: '0.9.0',
  displayName: 'DSH Plugin Creator',
  description: 'Plugin-development toolkit for DeepSeek Harness: bundle and skill checks, scaffolding, sandbox, adoption, release and repository tools for Creator mode.',
  outputKind: 'bundle',
  requires: ['tools', 'services', 'config'],
  configSchema: value => value ?? {},
  contractVersion: '1.0',
}

/**
 * The tools only ever used the Cordis context for `ctx.get('workingDirectory')`
 * through `sessionDirectory`. On the Creator contract that lookup is
 * `creatorCtx.getService(...)` (the `services` capability).
 */
function serviceLookup(creatorCtx) {
  return {
    get(name) {
      return creatorCtx.getService?.(name)
    },
  }
}

/**
 * The Creator body. Exported separately so the repository's own contract
 * generator and smoke tests can drive it with a mock CreatorContext instead of
 * a Cordis context.
 */
export async function activateCreator(creatorCtx) {
  const lookup = serviceLookup(creatorCtx)

  // Same order and definitions as the Cordis-plugin version; the Creator
  // context qualifies every name as `<creatorId>.<bare name>` and owns the
  // disposers, so unloading the Creator removes all of them.
  const registrations = [
    pluginCheck,
    projectCheck,
    pluginNew(() => sessionDirectory(lookup)),
    sandboxTool(() => sessionDirectory(lookup)),
    releaseTool,
    repoTool,
    uiTool(() => sessionDirectory(lookup)),
    adoptTool(() => sessionDirectory(lookup)),
  ]
  for (const definition of registrations) {
    await creatorCtx.tools.register(definition)
  }

  // `tools.guard(...)` is DSH's tool-service API, not part of CreatorContext.
  // Reach it through the `services` capability (getService('tools')) and
  // release the registration from our lifecycle handle.
  const toolsService = creatorCtx.getService?.('tools')
  const disposeGuard = toolsService?.guard?.(localInstallGuard)

  return {
    deactivate() {
      if (typeof disposeGuard === 'function') disposeGuard()
    },
  }
}

export const { name, Config, inject, apply } = defineCreatorPlugin(manifest, activateCreator)
