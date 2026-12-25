/**
 * DSH-side ship pipeline: the common mechanism with DSH readiness as the
 * default first step. Callers may still inject any readiness/packer/publisher
 * function; the order and result shape are the common ones.
 */

import { shipRelease as shipCommon } from '../common/ship.js'
import { inspectRelease } from './release.js'

export function shipRelease(directory, options = {}) {
  return shipCommon(directory, { readiness: () => inspectRelease(directory), ...options })
}
