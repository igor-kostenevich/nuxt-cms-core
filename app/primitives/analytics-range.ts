import type { CmsAnalyticsPeriod, CmsAnalyticsRange } from '../types/analytics'

/**
 * Days of the analytics reports (013). A period is the last N full days ending
 * yesterday, like "Last N days" in GA4; the previous period has the same
 * length and ends the day before. Dates are plain YYYY-MM-DD of the site time
 * zone; the form submissions are counted between the UTC instants of those
 * local midnights.
 */

const DAY_MS = 86_400_000

/** Today's date in a time zone, YYYY-MM-DD. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

/** A plain date moved by whole days (calendar arithmetic, no time zone). */
export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(year, month - 1, day) + days * DAY_MS).toISOString().slice(0, 10)
}

export function periodRange(period: CmsAnalyticsPeriod, today: string): CmsAnalyticsRange {
  return {
    from: addDays(today, -period),
    to: addDays(today, -1),
    previousFrom: addDays(today, -2 * period),
    previousTo: addDays(today, -period - 1),
  }
}

/** Every date from `from` to `to`, inclusive. */
export function datesBetween(from: string, to: string): string[] {
  const dates: string[] = []

  for (let date = from; date <= to; date = addDays(date, 1)) {
    dates.push(date)
  }

  return dates
}

/** Offset of a time zone from UTC at an instant, in ms (positive east of UTC). */
function zoneOffset(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant))
  const value = (type: string) => Number(parts.find(part => part.type === type)?.value)
  const local = Date.UTC(value('year'), value('month') - 1, value('day'), value('hour'), value('minute'), value('second'))
  return local - Math.floor(instant / 1000) * 1000
}

/**
 * Whether two IANA names are the same time zone for reporting. Google names
 * Kyiv `Europe/Kiev`, the site config says `Europe/Kyiv`: equal strings are
 * not required, equal UTC offsets over several years (daylight saving
 * included) are. An unknown name is never the same.
 */
export function sameTimeZone(a: string, b: string): boolean {
  if (a === b) {
    return true
  }

  try {
    // Twice a month over 2024–2028: both daylight saving switches of every year.
    for (let instant = Date.UTC(2024, 0, 1); instant < Date.UTC(2029, 0, 1); instant += 15 * 86_400_000) {
      if (zoneOffset(instant, a) !== zoneOffset(instant, b)) {
        return false
      }
    }

    return true
  }
  catch {
    return false
  }
}

/**
 * The UTC instant of local midnight of a date in a time zone. Checked twice,
 * so a daylight saving change on that day still gives the right instant.
 */
export function startOfDay(date: string, timeZone: string): Date {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number]
  const wall = Date.UTC(year, month - 1, day)
  let instant = wall - zoneOffset(wall, timeZone)
  instant = wall - zoneOffset(instant, timeZone)
  return new Date(instant)
}

/** [start, end) instants of an inclusive date range in a time zone. */
export function instantsOf(from: string, to: string, timeZone: string): { start: string, end: string } {
  return {
    start: startOfDay(from, timeZone).toISOString(),
    end: startOfDay(addDays(to, 1), timeZone).toISOString(),
  }
}

// Custom range (013) ---------------------------------------------------------------
// Shared by the server route (the check that counts) and the admin's calendar
// (its bounds). Plain YYYY-MM-DD in the site time zone, never a Date in the
// browser's or the server's zone.

/** Longest custom range, days inclusive. */
export const CUSTOM_RANGE_MAX_DAYS = 365
/** How far back a custom range may start: a product choice of V1, not a GA4 limit. */
export const CUSTOM_RANGE_HISTORY_YEARS = 2

const PRESETS = [7, 30, 90] as const

/** A real calendar date in `YYYY-MM-DD` (rejects 2026-02-30, 2025-02-29). */
export function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && addDays(value, 0) === value
}

/** Days from `from` to `to`, both included. */
export function daysInclusive(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number) as [number, number, number]
  const [ty, tm, td] = to.split('-').map(Number) as [number, number, number]
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000) + 1
}

/** The same calendar day N years earlier; 29 February becomes 28 February. */
export function yearsBefore(date: string, years: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number]
  const target = `${String(year - years).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  return isIsoDate(target) ? target : addDays(`${target.slice(0, 8)}01`, 27)
}

/** What the calendar may offer, for today in the site time zone. */
export function customRangeBounds(today: string): { min: string, max: string } {
  return { min: yearsBefore(today, CUSTOM_RANGE_HISTORY_YEARS), max: addDays(today, -1) }
}

/** A chosen range and the previous one of the same length, ending the day before it. */
export function customRange(from: string, to: string): CmsAnalyticsRange {
  const length = daysInclusive(from, to)
  return { from, to, previousFrom: addDays(from, -length), previousTo: addDays(from, -1) }
}

export type RangeSelection =
  | { ok: true, period: CmsAnalyticsPeriod | 'custom', range: CmsAnalyticsRange }
  | { ok: false, reason: string }

function single(value: unknown): string | null | undefined {
  if (value === undefined) {
    return undefined
  }

  return typeof value === 'string' ? value : null
}

/**
 * The period of a request: `?period=7|30|90`, `?from=…&to=…`, or nothing (30).
 * Strict: both forms together, one date alone, a repeated parameter, a date
 * that does not exist, the future, today, more than 365 days or older than two
 * years are refused with the reason.
 */
export function selectRange(query: Record<string, unknown>, today: string): RangeSelection {
  const period = single(query.period)
  const from = single(query.from)
  const to = single(query.to)

  if (period === null || from === null || to === null) {
    return { ok: false, reason: 'repeated' }
  }

  if (period !== undefined && (from !== undefined || to !== undefined)) {
    return { ok: false, reason: 'both' }
  }

  if (from === undefined && to === undefined) {
    const value = period === undefined ? 30 : Number(period)
    return (PRESETS as readonly number[]).includes(value) && (period === undefined || /^\d+$/.test(period))
      ? { ok: true, period: value as CmsAnalyticsPeriod, range: periodRange(value as CmsAnalyticsPeriod, today) }
      : { ok: false, reason: 'period' }
  }

  if (from === undefined || to === undefined) {
    return { ok: false, reason: 'incomplete' }
  }

  if (!isIsoDate(from) || !isIsoDate(to)) {
    return { ok: false, reason: 'date' }
  }

  const { min, max } = customRangeBounds(today)

  if (from > to) {
    return { ok: false, reason: 'order' }
  }

  if (to > max) {
    return { ok: false, reason: 'future' }
  }

  if (from < min) {
    return { ok: false, reason: 'too_old' }
  }

  if (daysInclusive(from, to) > CUSTOM_RANGE_MAX_DAYS) {
    return { ok: false, reason: 'too_long' }
  }

  return { ok: true, period: 'custom', range: customRange(from, to) }
}

/** The cache key of a range: presets and custom ranges with the same dates share it. */
export function rangeKey(range: Pick<CmsAnalyticsRange, 'from' | 'to'>): string {
  return `${range.from}|${range.to}`
}
