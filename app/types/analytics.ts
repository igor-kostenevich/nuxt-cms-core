/**
 * Analytics overview (013): what the admin screen and the future Dashboard
 * read. Provider-neutral: GA4 responses are mapped into it on the server
 * (server/cms/analytics/ga4.ts), the UI never sees the Google format.
 *
 * `null` always means "not available", never zero.
 */

export const CMS_ANALYTICS_PERIODS = [7, 30, 90] as const

export type CmsAnalyticsPeriod = (typeof CMS_ANALYTICS_PERIODS)[number]

/**
 * State of the report provider:
 * - `ready`: fresh data;
 * - `partial`: data with quality limits (thresholded, sampled, an `(other)` row);
 * - `collecting`: configured and answering, but nothing recorded yet;
 * - `stale`: the provider failed, the last successful report is shown;
 * - `not_configured`: no env for reports;
 * - `misconfigured`: env set but unusable, or Google refuses access;
 * - `quota`: Google quota exhausted;
 * - `unavailable`: Google did not answer.
 */
export type CmsAnalyticsProviderStatus =
  | 'ready'
  | 'partial'
  | 'collecting'
  | 'stale'
  | 'not_configured'
  | 'misconfigured'
  | 'quota'
  | 'unavailable'

export interface CmsAnalyticsMetric {
  current: number | null
  previous: number | null
  /** Rounded percent; null when previous is 0 or a value is unknown. */
  changePercent: number | null
}

export interface CmsAnalyticsShare {
  /**
   * Raw provider value ('Organic Search', 'mobile', 'DE' (ISO country), '/about',
   * '(not set)', '(other)'); `__other` = the rest. Untrusted: shown as text only.
   * The admin names a page from cms.content.ts when the path matches.
   */
  key: string
  value: number
  /** 0..1 among the categories of the same report; null for Top pages and items inside a group. */
  share: number | null
  /**
   * What the group is made of (sources of a channel, systems of a device type,
   * cities of a country): top six by value and `__other`. Absent when there is
   * nothing to tell apart.
   */
  children?: CmsAnalyticsShare[]
}

export interface CmsAnalyticsPoint {
  /** YYYY-MM-DD in the site time zone. */
  date: string
  visitors: number | null
  visits: number | null
  pageViews: number | null
}

export interface CmsAnalyticsRange {
  /** Inclusive dates, YYYY-MM-DD in the site time zone. */
  from: string
  to: string
  previousFrom: string
  previousTo: string
}

export interface CmsAnalyticsOverview {
  /** What was asked for: a preset or a custom range (`range` has its dates). */
  period: CmsAnalyticsPeriod | 'custom'
  /** Actual dates of the data shown, also when the report is a cached one. */
  range: CmsAnalyticsRange
  /** Site time zone (cms.config.ts `analytics.timeZone`). */
  timeZone: string
  setup: {
    /** The public site has a measurement ID. */
    trackingConfigured: boolean
    /** The server has a property ID and credentials. */
    reportsConfigured: boolean
  }
  /** Owner's switch (Settings); null when it could not be read. */
  trackingEnabled: boolean | null
  provider: {
    id: 'ga4'
    status: CmsAnalyticsProviderStatus
    /** When Core received the report — not how fresh Google's data is. */
    fetchedAt: string | null
    quality: { thresholded: boolean, sampled: boolean, otherRow: boolean }
    /** Time zone of the GA4 property when it differs from the site's. */
    timeZoneMismatch: string | null
    /** The property's reports in Google Analytics; null when not configured. */
    reportUrl: string | null
  }
  metrics: {
    visitors: CmsAnalyticsMetric
    visits: CmsAnalyticsMetric
    pageViews: CmsAnalyticsMetric
    /** From the CMS itself (inbox and archived, not spam); independent of the provider. */
    formSubmissions: CmsAnalyticsMetric
  }
  series: CmsAnalyticsPoint[] | null
  topPages: CmsAnalyticsShare[] | null
  sources: CmsAnalyticsShare[] | null
  devices: CmsAnalyticsShare[] | null
  countries: CmsAnalyticsShare[] | null
}
