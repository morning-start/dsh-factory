/**
 * DSH-side repository setup: the common mechanism, with the DSH plugin market's
 * discovery topic (`dsh-plugin`) as the product default. A caller that manages
 * another ecosystem passes its own topic.
 */

import * as common from '@morning-start/dsh-factory-sdk/common/repo'

/** The topic the DSH plugin market discovers repositories by. */
export const DEFAULT_TOPIC = 'dsh-plugin'

export { ghReady, githubSlug, inspectRepository } from '@morning-start/dsh-factory-sdk/common/repo'

export function planRepository(directory, options = {}) {
  return common.planRepository(directory, { ...options, topic: options.topic ?? DEFAULT_TOPIC })
}

export function createRepository(directory, options = {}) {
  return common.createRepository(directory, { ...options, topic: options.topic ?? DEFAULT_TOPIC })
}

export function updateRepository(directory, options = {}) {
  return common.updateRepository(directory, { ...options, topic: options.topic ?? DEFAULT_TOPIC })
}

export function handleRepo(plan = {}) {
  return common.handleRepo({ ...plan, topic: plan.topic ?? DEFAULT_TOPIC })
}
