import type { CmsAnalyticsOverview, CmsAnalyticsPeriod } from '../../types/analytics'
import { CmsDataError } from '../errors'

/** A preset, or a custom range of `YYYY-MM-DD` days of the site. */
export type CmsAnalyticsSelection = { period: CmsAnalyticsPeriod } | { from: string, to: string }

/**
 * Analytics (013). Not a Supabase table: the overview is assembled by the
 * server route of Core (`/api/cms/analytics/overview`), which holds the GA4
 * key. Browser only: the admin screen loads it after mount.
 */
export function createAnalyticsRepository() {
  async function getOverview(selection: CmsAnalyticsSelection): Promise<CmsAnalyticsOverview> {
    try {
      return await $fetch<CmsAnalyticsOverview>('/api/cms/analytics/overview', { query: selection })
    }
    catch (cause) {
      const status = (cause as { statusCode?: number }).statusCode
      // 401: the route found no valid session (023); 403: the session lacks the right.
      const code = status === 401 ? 'auth_rejected' : status === 403 ? 'permission_denied' : 'unknown'
      throw new CmsDataError(code, 'Failed to load analytics', { cause })
    }
  }

  return { getOverview }
}
