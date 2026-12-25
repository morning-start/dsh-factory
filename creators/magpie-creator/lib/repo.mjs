/**
 * Thin compatibility wrapper: repository setup lives in the SDK's common
 * capability layer (`@morning-start/dsh-factory-sdk/common/repo`). Magpie only
 * adds its own discovery topic on top of the shared handler.
 */
import { githubSlug, handleRepo as sdkHandleRepo } from '@morning-start/dsh-factory-sdk/common/repo'

export const TOPIC = 'magpie-plugin'
export { githubSlug }

export function handleRepo(plan = {}) {
  return sdkHandleRepo({ topic: TOPIC, ...plan })
}
