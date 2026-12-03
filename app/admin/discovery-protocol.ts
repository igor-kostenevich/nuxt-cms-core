/**
 * The message a discovery iframe sends its admin page when it is done
 * (010c-2, C-123). Shared by both sides; no dependencies, so the admin does
 * not load the editor to read it.
 */

import type { CmsDiscoveryFailure, CmsDiscoverySave } from '../data/repositories/field-discovery.repository'

export const DISCOVERY_MESSAGE = 'cms:discovered'

/** Query of Edit Mode in discovery mode: `?discover=<scan id>&scan=<lease token>`. */
export const DISCOVERY_QUERY = 'discover'
export const DISCOVERY_TOKEN_QUERY = 'scan'

export type DiscoveryOutcome =
  | { status: CmsDiscoverySave }
  | { status: 'failed', reason: CmsDiscoveryFailure }

export interface DiscoveryMessage {
  type: typeof DISCOVERY_MESSAGE
  scanId: string
  outcome: DiscoveryOutcome
}

const SAVED: readonly string[] = ['saved', 'changed', 'superseded', 'stale_scan', 'stale_build']
const FAILURES: readonly string[] = ['timeout', 'load', 'unbound', 'blocked', 'save']

/**
 * The outcome of the scan `scanId`, when `event` is its message: from this
 * origin, from the iframe of the scan, for this scan. Anything else is null and
 * ignored (another window, an old scan, a forged message).
 */
export function discoveryOutcome(
  event: Pick<MessageEvent, 'origin' | 'source' | 'data'>,
  expected: { origin: string, source: unknown, scanId: string },
): DiscoveryOutcome | null {
  if (event.origin !== expected.origin || event.source == null || event.source !== expected.source) {
    return null
  }

  const data = event.data as Partial<DiscoveryMessage> | null

  if (!data || typeof data !== 'object' || data.type !== DISCOVERY_MESSAGE || data.scanId !== expected.scanId) {
    return null
  }

  const outcome = data.outcome as { status?: unknown, reason?: unknown } | undefined

  if (outcome && typeof outcome.status === 'string' && SAVED.includes(outcome.status)) {
    return { status: outcome.status as CmsDiscoverySave }
  }

  if (outcome?.status === 'failed' && typeof outcome.reason === 'string' && FAILURES.includes(outcome.reason)) {
    return { status: 'failed', reason: outcome.reason as CmsDiscoveryFailure }
  }

  return null
}
