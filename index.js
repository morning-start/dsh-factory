/**
 * DSH Factory — Host plugin.
 *
 * Provides the `dsh-factory` Cordis service: one shared ResourceQueue and one
 * CreatorRegistry for every Creator plugin that registers through
 * `defineCreatorPlugin`. The service lives as long as this plugin's fiber;
 * unloading the bundle deactivates the Creators it owns.
 *
 * The SDK owns the queue, registry, lifecycle and both Cordis adapters
 * (`createFactoryService`, `defineCreatorPlugin`); this file only mounts it.
 */
import { createFactoryService } from '@morning-start/dsh-factory-sdk'

export const name = 'dsh-factory'

export function apply(ctx) {
  ctx.provide('dsh-factory', createFactoryService(ctx))
}
