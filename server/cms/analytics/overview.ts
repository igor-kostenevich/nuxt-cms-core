import type { CmsAnalyticsOverview, CmsAnalyticsPeriod, CmsAnalyticsProviderStatus, CmsAnalyticsRange } from '../../../app/types/analytics'
import { instantsOf, sameTimeZone } from '../../../app/primitives/analytics-range'
import type { CacheResult } from './cache'
import type { Ga4Setup } from './credentials'
import { metric, type Ga4Overview } from './ga4-reports'
import { Ga4Error } from './ga4'

/**
 * Assembles the overview (013) from its independent sources: the GA4 reports
 * (cached), the CMS's own form submissions and the owner's switch. A failing
 * source turns only its own part into nulls. The dates shown are those of the
 * report shown (a stale one carries its own), and the submissions are counted
 * for exactly them. `period` is what the user asked for.
 */

/** What the cache keeps: the report with the dates it was made for. */
export interface CachedReport {
  range: CmsAnalyticsRange
  overview: Ga4Overview
}

export interface OverviewSources {
  period: CmsAnalyticsPeriod | 'custom'
  range: CmsAnalyticsRange
  timeZone: string
  setup: Ga4Setup
  trackingConfigured: boolean
  reports: () => Promise<CacheResult<CachedReport>>
  countSubmissions: (start: string, end: string) => Promise<number>
  trackingEnabled: () => Promise<boolean>
}

const EMPTY_METRIC = { current: null, previous: null, changePercent: null }
const CLEAN = { thresholded: false, sampled: false, otherRow: false }

function errorStatus(error: unknown): CmsAnalyticsProviderStatus {
  if (!(error instanceof Ga4Error)) {
    return 'unavailable'
  }

  return error.kind === 'request' ? 'unavailable' : error.kind
}

export async function buildOverview(sources: OverviewSources): Promise<CmsAnalyticsOverview> {
  const { period, timeZone, setup } = sources
  let range = sources.range
  let status: CmsAnalyticsProviderStatus
  let ga: Ga4Overview | null = null
  let fetchedAt: number | null = null

  if (setup.status !== 'ready') {
    status = setup.status
  }
  else {
    const result = await sources.reports()

    if (result.kind === 'error') {
      status = errorStatus(result.error)
    }
    else {
      ga = result.value.overview
      range = result.value.range
      fetchedAt = result.fetchedAt
      status = result.kind === 'stale' ? 'stale' : ga.status
    }
  }

  const current = instantsOf(range.from, range.to, timeZone)
  const previous = instantsOf(range.previousFrom, range.previousTo, timeZone)
  const [submissions, trackingEnabled] = await Promise.all([
    Promise.all([
      sources.countSubmissions(current.start, current.end),
      sources.countSubmissions(previous.start, previous.end),
    ]).catch(() => null),
    sources.trackingEnabled().catch(() => null),
  ])

  return {
    period,
    range,
    timeZone,
    setup: { trackingConfigured: sources.trackingConfigured, reportsConfigured: setup.status !== 'not_configured' },
    trackingEnabled,
    provider: {
      id: 'ga4',
      status,
      fetchedAt: fetchedAt === null ? null : new Date(fetchedAt).toISOString(),
      quality: ga?.quality ?? CLEAN,
      timeZoneMismatch: ga?.propertyTimeZone && !sameTimeZone(ga.propertyTimeZone, timeZone) ? ga.propertyTimeZone : null,
      reportUrl: setup.status === 'ready' ? `https://analytics.google.com/analytics/web/#/p${setup.propertyId}/reports/intelligenthome` : null,
    },
    metrics: {
      visitors: ga?.metrics.visitors ?? EMPTY_METRIC,
      visits: ga?.metrics.visits ?? EMPTY_METRIC,
      pageViews: ga?.metrics.pageViews ?? EMPTY_METRIC,
      formSubmissions: submissions ? metric(submissions[0], submissions[1]) : EMPTY_METRIC,
    },
    series: ga?.series ?? null,
    topPages: ga?.topPages ?? null,
    sources: ga?.sources ?? null,
    devices: ga?.devices ?? null,
    countries: ga?.countries ?? null,
  }
}
