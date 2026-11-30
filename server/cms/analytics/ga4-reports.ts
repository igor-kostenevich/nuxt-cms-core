import type {
  CmsAnalyticsMetric,
  CmsAnalyticsOverview,
  CmsAnalyticsPoint,
  CmsAnalyticsRange,
  CmsAnalyticsShare,
} from '../../../app/types/analytics'
import { datesBetween } from '../../../app/primitives/analytics-range'

/**
 * GA4 Data API reports of the overview (013) and their mapping into the
 * provider-neutral contract. Pure: the HTTP call is in ga4.ts.
 *
 * Six reports: five go in one batchRunReports (Google allows five), countries
 * in a parallel runReport. Dates are absolute, computed once in the site time
 * zone (range.ts) and shared with the form submissions and the screen; Google
 * reads them as days of the property, so the zones must match
 * (`analytics.timeZone`). `endDate` is inclusive.
 */

// Visitors = activeUsers: what GA4 reports show as "Users".
const METRICS = ['activeUsers', 'sessions', 'screenPageViews'] as const

export interface Ga4ReportRequest {
  dateRanges: { startDate: string, endDate: string, name?: string }[]
  dimensions?: { name: string }[]
  metrics: { name: string }[]
  orderBys?: ({ dimension: { dimensionName: string } } | { metric: { metricName: string }, desc: boolean })[]
  limit?: number
  returnPropertyQuota?: boolean
}

export interface Ga4Report {
  /** All rows the report has, also beyond `limit`. */
  rowCount?: number
  rows?: { dimensionValues?: { value?: string }[], metricValues?: { value?: string }[] }[]
  metadata?: {
    timeZone?: string
    subjectToThresholding?: boolean
    samplingMetadatas?: unknown[]
    dataLossFromOtherRow?: boolean
    emptyReason?: string
  }
  propertyQuota?: { tokensPerDay?: { remaining?: number } }
}

export interface Ga4OverviewReports {
  summary: Ga4Report
  series: Ga4Report
  pages: Ga4Report
  channels: Ga4Report
  devices: Ga4Report
  countries: Ga4Report
}

/** Rows of the grouped reports; more would be the long tail of small sources / cities. */
const GROUPED_LIMIT = 250
/**
 * Channels worth opening: where exactly visitors come from (which social
 * network, which site). Search, email and the rest stay one line: the inside
 * says little to the owner.
 */
const DETAILED_CHANNELS = new Set(['Organic Social', 'Paid Social', 'Referral'])
/** How many items a group shows inside; the rest is one `__other` row. */
const CHILDREN = 6

function byMetric(metricName: string) {
  return [{ metric: { metricName }, desc: true }]
}

/** The batch (five reports) and the countries report, in that order. */
export function ga4OverviewRequests(dates: CmsAnalyticsRange, withQuota = false): { batch: Ga4ReportRequest[], countries: Ga4ReportRequest } {
  const quota = withQuota ? { returnPropertyQuota: true } : {}
  const current = { startDate: dates.from, endDate: dates.to, name: 'current' }
  const range = [current]
  const metrics = METRICS.map(name => ({ name }))

  return {
    batch: [
      {
        dateRanges: [current, { startDate: dates.previousFrom, endDate: dates.previousTo, name: 'previous' }],
        metrics,
        ...quota,
      },
      { dateRanges: range, dimensions: [{ name: 'date' }], metrics, orderBys: [{ dimension: { dimensionName: 'date' } }], limit: 200 },
      { dateRanges: range, dimensions: [{ name: 'pagePath' }], metrics: [{ name: 'screenPageViews' }], orderBys: byMetric('screenPageViews'), limit: 10 },
      // Two dimensions: the group and what is inside it (one report, no extra request).
      { dateRanges: range, dimensions: [{ name: 'sessionDefaultChannelGroup' }, { name: 'sessionSource' }], metrics: [{ name: 'sessions' }], orderBys: byMetric('sessions'), limit: GROUPED_LIMIT },
      { dateRanges: range, dimensions: [{ name: 'deviceCategory' }, { name: 'operatingSystem' }], metrics: [{ name: 'sessions' }], orderBys: byMetric('sessions'), limit: GROUPED_LIMIT },
    ],
    countries: { dateRanges: range, dimensions: [{ name: 'countryId' }], metrics: [{ name: 'sessions' }], orderBys: byMetric('sessions'), limit: 250 },
  }
}

export function changePercent(currentValue: number | null, previousValue: number | null): number | null {
  if (currentValue === null || previousValue === null || previousValue === 0) {
    return null
  }

  return Math.round(((currentValue - previousValue) / previousValue) * 100)
}

export function metric(currentValue: number | null, previousValue: number | null): CmsAnalyticsMetric {
  return { current: currentValue, previous: previousValue, changePercent: changePercent(currentValue, previousValue) }
}

function numberAt(row: NonNullable<Ga4Report['rows']>[number], index: number): number {
  const value = Number(row.metricValues?.[index]?.value)
  return Number.isFinite(value) ? value : 0
}

function rowsOf(report: Ga4Report) {
  return report.rows ?? []
}

/** Rows of a one-dimension report, sorted by value (the request sorts too). */
function shares(report: Ga4Report, withShare: boolean): CmsAnalyticsShare[] {
  const items = rowsOf(report)
    .map(row => ({ key: row.dimensionValues?.[0]?.value ?? '(not set)', value: numberAt(row, 0) }))
    .sort((a, b) => b.value - a.value)
  const total = items.reduce((sum, item) => sum + item.value, 0)

  return items.map(item => ({ ...item, share: withShare && total > 0 ? item.value / total : null }))
}

// Technical source names → what the owner recognizes. Unknown ones stay as Google gives them.
const SOURCE_NAMES: [RegExp, string][] = [
  [/^(?:l\.|lm\.|m\.)?instagram(?:\.com)?$|^ig$/i, 'Instagram'],
  [/^(?:l\.|lm\.|m\.)?facebook(?:\.com)?$|^fb$/i, 'Facebook'],
  [/^(?:www\.)?linkedin(?:\.com)?$|^lnkd\.in$/i, 'LinkedIn'],
  [/^t\.co$|^(?:www\.)?(?:twitter|x)(?:\.com)?$/i, 'X (Twitter)'],
  [/^(?:m\.|www\.)?youtube(?:\.com)?$|^youtu\.be$/i, 'YouTube'],
  [/^(?:www\.)?tiktok(?:\.com)?$/i, 'TikTok'],
  [/^t\.me$|^telegram(?:\.org|\.me)?$/i, 'Telegram'],
  [/^(?:\w+\.)?pinterest(?:\.\w+)?$/i, 'Pinterest'],
  [/^(?:www\.)?reddit(?:\.com)?$/i, 'Reddit'],
  [/^(?:www\.)?threads(?:\.net)?$/i, 'Threads'],
  [/^google(?:\.[a-z.]+)?$/i, 'Google'],
  [/^bing(?:\.com)?$/i, 'Bing'],
  [/^duckduckgo(?:\.com)?$/i, 'DuckDuckGo'],
  [/^yahoo(?:\.[a-z.]+)?$/i, 'Yahoo'],
  [/^chatgpt\.com$|^chat\.openai\.com$/i, 'ChatGPT'],
  [/^\(direct\)$/i, '(direct)'],
]

const SYSTEM_NAMES: Record<string, string> = { Macintosh: 'macOS', 'Chrome OS': 'ChromeOS' }

export function sourceName(raw: string): string {
  return SOURCE_NAMES.find(([pattern]) => pattern.test(raw))?.[1] ?? raw
}

function systemName(raw: string): string {
  return SYSTEM_NAMES[raw] ?? raw
}

function childrenOf(values: Map<string, number>): CmsAnalyticsShare[] {
  const items = [...values].map(([key, value]) => ({ key, value, share: null })).sort((a, b) => b.value - a.value)

  if (items.length <= CHILDREN) {
    return items
  }

  const rest = items.slice(CHILDREN).reduce((sum, item) => sum + item.value, 0)
  return [...items.slice(0, CHILDREN), { key: '__other', value: rest, share: null }]
}

/**
 * Rows of a two-dimension report (group, inside): groups summed, sorted, with
 * their share of the report; inside a group, its items by value (top six and
 * the rest). A group whose only item is itself or `(not set)` has no children.
 * Works with one-dimension rows too (no children then).
 */
function groupedShares(report: Ga4Report, name: (raw: string) => string, detailed: (group: string) => boolean = () => true): CmsAnalyticsShare[] {
  const groups = new Map<string, { value: number, inside: Map<string, number> }>()

  for (const row of rowsOf(report)) {
    const key = row.dimensionValues?.[0]?.value ?? '(not set)'
    const child = row.dimensionValues?.[1]?.value
    const value = numberAt(row, 0)
    const group = groups.get(key) ?? { value: 0, inside: new Map<string, number>() }
    group.value += value

    if (child !== undefined) {
      const childKey = name(child)
      group.inside.set(childKey, (group.inside.get(childKey) ?? 0) + value)
    }

    groups.set(key, group)
  }

  const total = [...groups.values()].reduce((sum, group) => sum + group.value, 0)

  return [...groups]
    .map(([key, group]) => {
      const children = childrenOf(group.inside)
      const useful = detailed(key)
        && (children.length > 1 || (children.length === 1 && !['(not set)', '(direct)', key].includes(children[0]!.key)))
      return { key, value: group.value, share: total > 0 ? group.value / total : null, ...(useful ? { children } : {}) }
    })
    .sort((a, b) => b.value - a.value)
}

/** Top `limit` and the rest summed into `__other` (shares stay of the whole report). */
function topWithRest(items: CmsAnalyticsShare[], limit: number): CmsAnalyticsShare[] {
  if (items.length <= limit) {
    return items
  }

  const rest = items.slice(limit)
  const value = rest.reduce((sum, item) => sum + item.value, 0)
  const share = rest.reduce((sum, item) => sum + (item.share ?? 0), 0)
  return [...items.slice(0, limit), { key: '__other', value, share }]
}

function seriesOf(report: Ga4Report, range: CmsAnalyticsRange, fillWithZero: boolean): CmsAnalyticsPoint[] {
  const byDate = new Map<string, CmsAnalyticsPoint>()

  for (const row of rowsOf(report)) {
    const raw = row.dimensionValues?.[0]?.value ?? ''
    const date = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`
    byDate.set(date, { date, visitors: numberAt(row, 0), visits: numberAt(row, 1), pageViews: numberAt(row, 2) })
  }

  const empty = fillWithZero ? 0 : null
  return datesBetween(range.from, range.to).map(date =>
    byDate.get(date) ?? { date, visitors: empty, visits: empty, pageViews: empty })
}

export type Ga4Overview = Pick<CmsAnalyticsOverview, 'series' | 'topPages' | 'sources' | 'devices' | 'countries'> & {
  status: 'ready' | 'partial' | 'collecting'
  /** A request failed (the batch or countries): the rest is shown, the cache keeps an earlier full report for fallback. */
  incomplete: boolean
  quality: CmsAnalyticsOverview['provider']['quality']
  propertyTimeZone: string | null
  metrics: Pick<CmsAnalyticsOverview['metrics'], 'visitors' | 'visits' | 'pageViews'>
  tokensRemaining: number | null
}

/**
 * A failed request leaves its reports out: no `summary` (the batch failed) or
 * no `countries`. Only what is missing becomes null.
 */
export function mapGa4Overview(reports: Partial<Ga4OverviewReports>, range: CmsAnalyticsRange): Ga4Overview {
  const batchOk = reports.summary !== undefined
  const countriesOk = reports.countries !== undefined
  const all = Object.values(reports).filter((report): report is Ga4Report => report !== undefined)
  const quality = {
    thresholded: all.some(report => report.metadata?.subjectToThresholding === true),
    sampled: all.some(report => (report.metadata?.samplingMetadatas?.length ?? 0) > 0),
    // A grouped report cut at its row limit undercounts its groups a little: say "approximate".
    // (Top pages is cut on purpose: 10 rows of many.)
    otherRow: all.some(report => report.metadata?.dataLossFromOtherRow === true)
      || [reports.channels, reports.devices].some(report =>
        report?.rowCount !== undefined && report.rowCount > (report.rows?.length ?? 0)),
  }
  const exact = !quality.thresholded && !quality.sampled && !quality.otherRow

  // Rows whose metrics are all zero are omitted by the API: a missing range row
  // is a period without visits, unless both are missing (nothing recorded yet).
  const summaryRows = batchOk ? rowsOf(reports.summary!) : []
  const rangeRow = (name: string) => summaryRows.find(row => row.dimensionValues?.[0]?.value === name)
  const currentRow = rangeRow('current')
  const previousRow = rangeRow('previous')
  const collecting = batchOk && !currentRow && !previousRow
  const incomplete = !batchOk || !countriesOk
  // A missing row is zero only when nothing was hidden; else unknown.
  const value = (row: typeof currentRow, index: number) =>
    (!batchOk || collecting ? null : row ? numberAt(row, index) : exact ? 0 : null)
  const fromBatch = <T>(map: () => T): T | null => (batchOk && !collecting ? map() : null)

  return {
    status: collecting && countriesOk ? 'collecting' : exact && !incomplete ? 'ready' : 'partial',
    incomplete,
    quality,
    propertyTimeZone: all.find(report => report.metadata?.timeZone)?.metadata?.timeZone ?? null,
    metrics: {
      visitors: metric(value(currentRow, 0), value(previousRow, 0)),
      visits: metric(value(currentRow, 1), value(previousRow, 1)),
      pageViews: metric(value(currentRow, 2), value(previousRow, 2)),
    },
    // A missing date is a day without visits only when nothing was hidden.
    series: fromBatch(() => seriesOf(reports.series ?? {}, range, exact)),
    topPages: fromBatch(() => shares(reports.pages ?? {}, false).slice(0, 10)),
    sources: fromBatch(() => groupedShares(reports.channels ?? {}, sourceName, group => DETAILED_CHANNELS.has(group))),
    devices: fromBatch(() => groupedShares(reports.devices ?? {}, systemName)),
    countries: countriesOk && !collecting ? topWithRest(shares(reports.countries!, true), 5) : null,
    tokensRemaining: reports.summary?.propertyQuota?.tokensPerDay?.remaining ?? null,
  }
}
