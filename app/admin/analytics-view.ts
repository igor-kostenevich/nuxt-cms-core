import type { CmsAnalyticsMetric, CmsAnalyticsOverview, CmsAnalyticsShare } from '../types/analytics'

/**
 * Presentation of the Analytics overview (013): plain words for the owner,
 * localized numbers, and never a zero for a value that is unknown.
 */

type Translate = (key: string, params?: Record<string, string | number>) => string

// GA4 default channel groups worth a translation; others are shown as Google names them.
const CHANNELS: Record<string, string> = {
  'Direct': 'direct',
  'Organic Search': 'organicSearch',
  'Paid Search': 'paidSearch',
  'Organic Social': 'organicSocial',
  'Paid Social': 'paidSocial',
  'Referral': 'referral',
  'Email': 'email',
  'Organic Video': 'video',
  'Paid Video': 'paidVideo',
  'Display': 'display',
  'Cross-network': 'crossNetwork',
  'Paid Other': 'paidOther',
  'Organic Shopping': 'organicShopping',
  'Paid Shopping': 'paidShopping',
  'Affiliates': 'affiliates',
  'SMS': 'sms',
  'Mobile Push Notifications': 'push',
  'Audio': 'audio',
  // GA4 could not tell where the visit came from: the same word as (not set).
  'Unassigned': 'unknown',
}

const DEVICES: Record<string, string> = {
  desktop: 'desktop',
  mobile: 'mobile',
  tablet: 'tablet',
  'smart tv': 'tv',
}

/** Google's placeholders and our own rest row. */
function special(key: string, t: Translate): string | null {
  if (key === '__other') {
    return t('cms.analytics.others')
  }

  if (key === '(not set)' || key === '') {
    return t('cms.analytics.unknown')
  }

  if (key === '(other)') {
    return t('cms.analytics.otherRow')
  }

  return null
}

/** An item inside a group (a source, a system, a city): Google's placeholders translated, the rest as is. */
export function itemLabel(key: string, t: Translate): string {
  return special(key, t) ?? key
}

export function sourceLabel(key: string, t: Translate): string {
  return special(key, t) ?? (CHANNELS[key] ? t(`cms.analytics.channels.${CHANNELS[key]}`) : key)
}

export function deviceLabel(key: string, t: Translate): string {
  const device = DEVICES[key.toLowerCase()]
  return special(key, t) ?? (device ? t(`cms.analytics.deviceNames.${device}`) : key)
}

export function countryLabel(key: string, t: Translate, locale: string): string {
  const placeholder = special(key, t)

  if (placeholder) {
    return placeholder
  }

  if (!/^[A-Z]{2}$/.test(key)) {
    return key
  }

  try {
    return new Intl.DisplayNames([locale], { type: 'region' }).of(key) ?? key
  }
  catch {
    return key
  }
}

/** A row of the ranked lists (sources, devices, countries): ready to show. */
export interface AnalyticsShareRow {
  key: string
  name: string
  count: string
  share: string
  /** Bar length, 0..100. */
  width: number
  /** Admin color token of the row when the list is a chart legend. */
  color?: string
  /** What the group is made of (opened in place); null when there is nothing inside. */
  children: { key: string, name: string, count: string, width: number }[] | null
}

/**
 * Device colors, by device and not by order: a type keeps its color whatever
 * the ranking. Admin tokens that differ clearly on the card.
 */
const DEVICE_COLORS: Record<string, string> = {
  mobile: '--cms-primary',
  desktop: '--cms-neutral-700',
  tablet: '--cms-neutral-500',
}

export function deviceColor(key: string): string {
  return DEVICE_COLORS[key.toLowerCase()] ?? '--cms-neutral-300'
}

/** A provider string is untrusted: cut to a sane length for the list. */
export function clip(value: string, max = 120): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

export function formatCount(value: number | null, locale: string): string {
  return value === null ? '—' : new Intl.NumberFormat(locale).format(value)
}

export function formatShare(share: number | null, locale: string): string {
  return share === null ? '—' : new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: share < 0.01 && share > 0 ? 1 : 0 }).format(share)
}

export interface MetricDelta {
  text: string
  tone: 'up' | 'down' | 'flat'
}

/** "+8%" vs the previous period; null when it cannot be computed (previous 0 or unknown). */
export function metricDelta(metric: CmsAnalyticsMetric, locale: string): MetricDelta | null {
  if (metric.changePercent === null) {
    return null
  }

  const value = metric.changePercent
  const text = new Intl.NumberFormat(locale, { signDisplay: 'exceptZero', maximumFractionDigits: 0 }).format(value)
  return { text: `${text}%`, tone: value > 0 ? 'up' : value < 0 ? 'down' : 'flat' }
}

/** A short date of the chart axis and tooltip, in the admin's language. */
export function shortDate(date: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
}

export function rangeText(overview: Pick<CmsAnalyticsOverview, 'range'>, locale: string): string {
  const format = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  return format.formatRange(new Date(`${overview.range.from}T00:00:00Z`), new Date(`${overview.range.to}T00:00:00Z`))
}

/** Width of a bar, in percent of the largest value of the list. */
export function barWidth(item: CmsAnalyticsShare, items: CmsAnalyticsShare[]): number {
  const max = Math.max(...items.map(entry => entry.value), 0)
  return max > 0 ? Math.max(2, Math.round((item.value / max) * 100)) : 0
}

export type AnalyticsNotice = { tone: 'info' | 'warning' | 'danger', key: string }

/** What the screen says above the numbers, most important first. */
export function analyticsNotices(overview: CmsAnalyticsOverview): AnalyticsNotice[] {
  const notices: AnalyticsNotice[] = []
  const status = overview.provider.status

  if (status === 'not_configured') {
    notices.push({ tone: 'info', key: 'notConfigured' })
  }
  else if (status === 'misconfigured') {
    notices.push({ tone: 'danger', key: 'misconfigured' })
  }
  else if (status === 'quota') {
    notices.push({ tone: 'warning', key: 'quota' })
  }
  else if (status === 'unavailable') {
    notices.push({ tone: 'warning', key: 'unavailable' })
  }
  else if (status === 'stale') {
    notices.push({ tone: 'warning', key: 'stale' })
  }
  else if (status === 'collecting') {
    notices.push({ tone: 'info', key: 'collecting' })
  }
  else if (status === 'partial') {
    notices.push({ tone: 'info', key: 'partial' })
  }

  if (overview.trackingEnabled === false) {
    notices.push({ tone: 'warning', key: 'disabled' })
  }

  if (overview.setup.reportsConfigured && !overview.setup.trackingConfigured) {
    notices.push({ tone: 'info', key: 'noTracking' })
  }

  if (overview.provider.timeZoneMismatch) {
    notices.push({ tone: 'info', key: 'timeZone' })
  }

  return notices
}
