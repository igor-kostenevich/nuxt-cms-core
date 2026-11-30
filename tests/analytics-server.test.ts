import { describe, expect, it, vi } from 'vitest'
import { createReportCache } from '../server/cms/analytics/cache'
import { parseCredentials, readGa4Setup } from '../server/cms/analytics/credentials'
import { changePercent, ga4OverviewRequests, mapGa4Overview, type Ga4OverviewReports, type Ga4Report } from '../server/cms/analytics/ga4-reports'
import { Ga4Error, ga4ErrorKind } from '../server/cms/analytics/ga4'
import { buildOverview, type OverviewSources } from '../server/cms/analytics/overview'
import { addDays, datesBetween, instantsOf, periodRange, startOfDay, todayIn } from '../app/primitives/analytics-range'

const KEY = '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n'
const JSON_KEY = JSON.stringify({ type: 'service_account', client_email: 'cms@project.iam.gserviceaccount.com', private_key: KEY })

describe('analytics range', () => {
  it('ends the period yesterday and keeps the previous one the same length', () => {
    expect(periodRange(7, '2026-11-28')).toEqual({
      from: '2026-11-21',
      to: '2026-11-27',
      previousFrom: '2026-11-14',
      previousTo: '2026-11-20',
    })
    expect(datesBetween('2026-11-21', '2026-11-27')).toHaveLength(7)
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29')
  })

  it('takes today in the site time zone', () => {
    const instant = new Date('2026-11-28T02:00:00Z')
    expect(todayIn('UTC', instant)).toBe('2026-11-28')
    expect(todayIn('America/New_York', instant)).toBe('2026-11-27')
  })

  it('finds local midnight across daylight saving changes', () => {
    expect(startOfDay('2026-03-29', 'Europe/Kyiv').toISOString()).toBe('2026-03-28T22:00:00.000Z')
    expect(startOfDay('2026-03-30', 'Europe/Kyiv').toISOString()).toBe('2026-03-29T21:00:00.000Z')
    expect(startOfDay('2026-11-01', 'America/New_York').toISOString()).toBe('2026-11-01T04:00:00.000Z')
    expect(instantsOf('2026-11-01', '2026-11-01', 'America/New_York')).toEqual({
      start: '2026-11-01T04:00:00.000Z',
      end: '2026-11-02T05:00:00.000Z',
    })
  })
})

describe('analytics credentials', () => {
  it('reads the key file raw, in base64 and with literal \\n', () => {
    expect(parseCredentials(JSON_KEY)?.clientEmail).toBe('cms@project.iam.gserviceaccount.com')
    expect(parseCredentials(Buffer.from(JSON_KEY).toString('base64'))?.privateKey).toBe(KEY)
    const escaped = JSON_KEY.replace(/\\n/g, '\\\\n')
    expect(parseCredentials(escaped)?.privateKey).toBe(KEY)
    expect(parseCredentials('{"client_email":"x"}')).toBeNull()
    expect(parseCredentials('not a key')).toBeNull()
  })

  it('tells missing, incomplete and broken configuration apart', () => {
    expect(readGa4Setup('', '')).toEqual({ status: 'not_configured' })
    expect(readGa4Setup('123', '')).toEqual({ status: 'misconfigured', reason: 'incomplete' })
    expect(readGa4Setup('G-ABC', JSON_KEY)).toEqual({ status: 'misconfigured', reason: 'property' })
    expect(readGa4Setup('123', 'oops')).toEqual({ status: 'misconfigured', reason: 'credentials' })
    expect(readGa4Setup('properties/123', JSON_KEY)).toMatchObject({ status: 'ready', propertyId: '123' })
  })

  it('accepts values as Nuxt parses them from the environment: a number and a JSON object', () => {
    expect(readGa4Setup(123456789, JSON.parse(JSON_KEY))).toMatchObject({ status: 'ready', propertyId: '123456789' })
    expect(readGa4Setup(undefined, undefined)).toEqual({ status: 'not_configured' })
  })
})

describe('GA4 requests and errors', () => {
  it('asks five reports in a batch and countries apart, sorted by their metric, for exact dates', () => {
    const { batch, countries } = ga4OverviewRequests(periodRange(30, '2026-11-28'))
    expect(batch).toHaveLength(5)
    expect(batch[0]!.dateRanges).toEqual([
      { startDate: '2026-10-29', endDate: '2026-11-27', name: 'current' },
      { startDate: '2026-09-29', endDate: '2026-10-28', name: 'previous' },
    ])
    expect(countries.dateRanges).toEqual([{ startDate: '2026-10-29', endDate: '2026-11-27', name: 'current' }])
    expect(batch[0]!.metrics.map(metric => metric.name)).toEqual(['activeUsers', 'sessions', 'screenPageViews'])
    expect(batch[2]).toMatchObject({ limit: 10, orderBys: [{ metric: { metricName: 'screenPageViews' }, desc: true }] })
    expect(countries).toMatchObject({ orderBys: [{ metric: { metricName: 'sessions' }, desc: true }] })
    expect(batch[0]!.returnPropertyQuota).toBeUndefined()
  })

  it('maps Google errors to what the admin can act on', () => {
    expect(ga4ErrorKind(429, 'RESOURCE_EXHAUSTED')).toBe('quota')
    expect(ga4ErrorKind(403, 'PERMISSION_DENIED')).toBe('misconfigured')
    expect(ga4ErrorKind(503, 'UNAVAILABLE')).toBe('unavailable')
    expect(ga4ErrorKind(400, 'INVALID_ARGUMENT')).toBe('request')
  })

  it('computes the change only against a known non-zero previous value', () => {
    expect(changePercent(120, 100)).toBe(20)
    expect(changePercent(5, 0)).toBeNull()
    expect(changePercent(null, 10)).toBeNull()
  })
})

function report(rows: [string[], number[]][], metadata: Ga4Report['metadata'] = {}): Ga4Report {
  return {
    rows: rows.map(([dimensions, metrics]) => ({
      dimensionValues: dimensions.map(value => ({ value })),
      metricValues: metrics.map(value => ({ value: String(value) })),
    })),
    metadata: { timeZone: 'UTC', ...metadata },
  }
}

const RANGE = periodRange(7, '2026-11-28')

function reports(overrides: Partial<Ga4OverviewReports> = {}): Ga4OverviewReports {
  return {
    summary: report([[['current'], [100, 150, 400]], [['previous'], [80, 0, 380]]]),
    series: report([[['20261121'], [10, 15, 40]], [['20261123'], [20, 30, 80]]]),
    pages: report([[['/about'], [50]], [['/'], [300]]]),
    channels: report([[['Direct'], [90]], [['Organic Search'], [60]]]),
    devices: report([[['mobile'], [100]], [['desktop'], [50]]]),
    countries: report([['A', 'B', 'C', 'D', 'E', 'F', 'G'].map(name => [[name], [10]] as [string[], number[]])].flat()),
    ...overrides,
  }
}

describe('GA4 mapping', () => {
  it('maps summary, deltas, series, sorted pages and shares', () => {
    const overview = mapGa4Overview(reports(), RANGE)
    expect(overview.status).toBe('ready')
    expect(overview.metrics.visitors).toEqual({ current: 100, previous: 80, changePercent: 25 })
    expect(overview.metrics.visits.changePercent).toBeNull()
    expect(overview.series).toHaveLength(7)
    expect(overview.series![1]).toEqual({ date: '2026-11-22', visitors: 0, visits: 0, pageViews: 0 })
    expect(overview.topPages!.map(page => page.key)).toEqual(['/', '/about'])
    expect(overview.sources).toEqual([
      { key: 'Direct', value: 90, share: 0.6 },
      { key: 'Organic Search', value: 60, share: 0.4 },
    ])
  })

  it('groups sources by channel with readable names, top six and the rest inside', () => {
    const channels = report([
      [['Organic Social', 'l.instagram.com'], [300]],
      [['Organic Social', 'instagram.com'], [200]],
      [['Organic Social', 'lnkd.in'], [150]],
      [['Organic Social', 'linkedin.com'], [50]],
      [['Organic Social', 't.co'], [40]],
      [['Organic Social', 'm.facebook.com'], [30]],
      [['Organic Social', 'tiktok.com'], [20]],
      [['Organic Social', 'threads.net'], [10]],
      [['Organic Social', 'vk.com'], [5]],
      [['Direct', '(direct)'], [195]],
    ])
    const [social, direct] = mapGa4Overview(reports({ channels }), RANGE).sources!
    expect(social).toMatchObject({ key: 'Organic Social', value: 805, share: 805 / 1000 })
    expect(social!.children).toEqual([
      { key: 'Instagram', value: 500, share: null },
      { key: 'LinkedIn', value: 200, share: null },
      { key: 'X (Twitter)', value: 40, share: null },
      { key: 'Facebook', value: 30, share: null },
      { key: 'TikTok', value: 20, share: null },
      { key: 'Threads', value: 10, share: null },
      { key: '__other', value: 5, share: null },
    ])
    expect(direct).toEqual({ key: 'Direct', value: 195, share: 0.195 })
  })

  it('opens social media and other sites, not search or email; devices by system; countries flat', () => {
    const channels = report([
      [['Organic Search', 'google'], [80]], [['Organic Search', 'bing'], [20]],
      [['Email', 'newsletter'], [30]], [['Email', 'mailchimp'], [10]],
      [['Referral', 'dribbble.com'], [25]], [['Referral', 'chatgpt.com'], [15]],
    ])
    const devices = report([[['mobile', 'iOS'], [60]], [['mobile', 'Android'], [40]], [['desktop', 'Macintosh'], [30]]])
    const countries = report([[['UA'], [70]], [['PL'], [10]]])
    const overview = mapGa4Overview(reports({ channels, devices, countries }), RANGE)
    const byKey = new Map(overview.sources!.map(item => [item.key, item]))
    expect(byKey.get('Organic Search')!.children).toBeUndefined()
    expect(byKey.get('Email')!.children).toBeUndefined()
    expect(byKey.get('Referral')!.children!.map(child => child.key)).toEqual(['dribbble.com', 'ChatGPT'])
    expect(overview.devices![0]!.children!.map(child => child.key)).toEqual(['iOS', 'Android'])
    expect(overview.devices![1]).toMatchObject({ key: 'desktop', children: [{ key: 'macOS', value: 30 }] })
    expect(overview.countries).toEqual([{ key: 'UA', value: 70, share: 70 / 80 }, { key: 'PL', value: 10, share: 10 / 80 }])
  })

  it('flags a grouped report cut at its limit as approximate, but not Top pages', () => {
    const cut = { ...report([[['Direct', '(direct)'], [10]]]), rowCount: 400 }
    expect(mapGa4Overview(reports({ channels: cut }), RANGE).quality.otherRow).toBe(true)
    const pages = { ...report([[['/'], [10]]]), rowCount: 400 }
    expect(mapGa4Overview(reports({ pages }), RANGE).quality.otherRow).toBe(false)
  })

  it('folds countries past the top five into __other', () => {
    const countries = mapGa4Overview(reports(), RANGE).countries!
    expect(countries.map(country => country.key)).toEqual(['A', 'B', 'C', 'D', 'E', '__other'])
    expect(countries.at(-1)).toMatchObject({ value: 20 })
    expect(countries.at(-1)!.share).toBeCloseTo(2 / 7)
  })

  it('does not invent zeros when data is thresholded', () => {
    const overview = mapGa4Overview(reports({ series: report([[['20261121'], [10, 15, 40]]], { subjectToThresholding: true }) }), RANGE)
    expect(overview.status).toBe('partial')
    expect(overview.quality.thresholded).toBe(true)
    expect(overview.series![1]!.visitors).toBeNull()
  })

  it('reports collecting when nothing was recorded in either period', () => {
    const overview = mapGa4Overview(reports({ summary: report([]) }), RANGE)
    expect(overview.status).toBe('collecting')
    expect(overview.metrics.visitors.current).toBeNull()
    expect(overview.series).toBeNull()
  })

  it('keeps a missing current row unknown when data was hidden', () => {
    const summary = report([[['previous'], [5, 6, 7]]], { subjectToThresholding: true })
    expect(mapGa4Overview(reports({ summary }), RANGE).metrics.visitors.current).toBeNull()
  })

  it('keeps the batch when countries fail, and countries when the batch fails', () => {
    const { countries: _countries, ...batchOnly } = reports()
    const noCountries = mapGa4Overview(batchOnly, RANGE)
    expect(noCountries).toMatchObject({ status: 'partial', incomplete: true, countries: null })
    expect(noCountries.metrics.visitors.current).toBe(100)
    expect(noCountries.series).toHaveLength(7)

    const noBatch = mapGa4Overview({ countries: reports().countries }, RANGE)
    expect(noBatch).toMatchObject({ status: 'partial', incomplete: true, series: null, topPages: null })
    expect(noBatch.metrics.visitors.current).toBeNull()
    expect(noBatch.countries).toHaveLength(6)
  })

  it('treats a missing current row as a period without visits', () => {
    const overview = mapGa4Overview(reports({ summary: report([[['previous'], [5, 6, 7]]]) }), RANGE)
    expect(overview.metrics.visitors).toEqual({ current: 0, previous: 5, changePercent: -100 })
  })
})

describe('report cache', () => {
  function cache(now: { t: number }, extra: Partial<Parameters<typeof createReportCache<string>>[0]> = {}) {
    return createReportCache<string>({
      ttlMs: 1000,
      maxEntries: 3,
      now: () => now.t,
      cooldownFor: error => (error instanceof Ga4Error && error.kind === 'request' ? 0 : 500),
      ...extra,
    })
  }

  it('shares one report and one request for the same dates, presets and custom alike', async () => {
    const now = { t: 0 }
    const c = cache(now)
    const load = vi.fn(async () => 'v')
    const [a, b] = await Promise.all([c.get('2026-11-21|2026-11-27', load, 'preset:7'), c.get('2026-11-21|2026-11-27', load)])
    expect(load).toHaveBeenCalledTimes(1)
    expect([a.kind, b.kind]).toEqual(['fresh', 'fresh'])
    expect(await c.get('2026-11-21|2026-11-27', load)).toMatchObject({ kind: 'fresh', value: 'v' })
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('keeps at most maxEntries ranges, dropping the least recently used', async () => {
    const now = { t: 0 }
    const c = cache(now)
    for (const key of ['a', 'b', 'c']) {
      await c.get(key, async () => key)
    }
    await c.get('a', async () => 'never')
    await c.get('d', async () => 'd')
    expect(c.size()).toBe(3)
    const reload = vi.fn(async () => 'b2')
    expect(await c.get('b', reload)).toMatchObject({ value: 'b2' })
    expect(reload).toHaveBeenCalledTimes(1)
    expect(await c.get('a', async () => 'x')).toMatchObject({ value: 'a' })
  })

  it('cools the whole provider down: another range does not ask Google meanwhile', async () => {
    const now = { t: 0 }
    const c = cache(now)
    await c.get('x', async () => { throw new Ga4Error('quota') })
    const other = vi.fn(async () => 'y')
    expect(await c.get('y', other)).toMatchObject({ kind: 'error' })
    expect(other).not.toHaveBeenCalled()
    now.t = 600
    expect(await c.get('y', other)).toMatchObject({ kind: 'fresh', value: 'y' })
  })

  it('does not cool down for an error of one request only', async () => {
    const now = { t: 0 }
    const c = cache(now)
    await c.get('x', async () => { throw new Ga4Error('request') })
    expect(await c.get('y', async () => 'y')).toMatchObject({ kind: 'fresh' })
  })

  it('falls back for a preset to its last report of an earlier day, never for a custom range', async () => {
    const now = { t: 0 }
    const c = cache(now)
    await c.get('2026-11-20|2026-11-26', async () => 'yesterday', 'preset:7')
    now.t = 5000
    const failing = async () => { throw new Ga4Error('unavailable') }
    expect(await c.get('2026-11-21|2026-11-27', failing, 'preset:7')).toMatchObject({ kind: 'stale', value: 'yesterday', fetchedAt: 0 })
    expect(await c.get('2026-11-01|2026-11-27', failing)).toMatchObject({ kind: 'error' })
  })

  it('serves an incomplete report while fresh but falls back to the last complete one', async () => {
    const now = { t: 0 }
    const c = cache(now, { isComplete: value => !value.startsWith('partial') })
    await c.get('r', async () => 'full')
    now.t = 2000
    expect(await c.get('r', async () => 'partial')).toMatchObject({ kind: 'fresh', value: 'partial' })
    now.t = 4000
    expect(await c.get('r', async () => { throw new Ga4Error('unavailable') })).toMatchObject({ kind: 'stale', value: 'full' })
  })
})

const RANGE_ROW = { range: RANGE, overview: mapGa4Overview(reports(), RANGE) }

function sources(overrides: Partial<OverviewSources> = {}): OverviewSources {
  return {
    period: 7,
    range: RANGE,
    timeZone: 'UTC',
    setup: { status: 'ready', propertyId: '1', credentials: { clientEmail: 'a@b', privateKey: KEY } },
    trackingConfigured: true,
    reports: async () => ({ kind: 'fresh', value: RANGE_ROW, fetchedAt: 0 }),
    countSubmissions: async start => (start.startsWith('2026-11-21') ? 12 : 10),
    trackingEnabled: async () => true,
    ...overrides,
  }
}

describe('overview assembly', () => {
  it('combines GA4, submissions and the switch', async () => {
    const overview = await buildOverview(sources())
    expect(overview.provider.status).toBe('ready')
    expect(overview.range).toEqual(RANGE)
    expect(overview.metrics.formSubmissions).toEqual({ current: 12, previous: 10, changePercent: 20 })
    expect(overview.trackingEnabled).toBe(true)
  })

  it('keeps submissions when GA4 is not configured or fails', async () => {
    const missing = await buildOverview(sources({ setup: { status: 'not_configured' } }))
    expect(missing.provider.status).toBe('not_configured')
    expect(missing.setup.reportsConfigured).toBe(false)
    expect(missing.metrics.visitors.current).toBeNull()
    expect(missing.metrics.formSubmissions.current).toBe(12)

    const failed = await buildOverview(sources({ reports: async () => ({ kind: 'error', error: new Ga4Error('quota') }) }))
    expect(failed.provider.status).toBe('quota')
    expect(failed.metrics.formSubmissions.current).toBe(12)
  })

  it('shows and counts the dates of a stale report, keeping the period asked for', async () => {
    const counted: string[] = []
    const older = periodRange(7, '2026-11-27')
    const overview = await buildOverview(sources({
      reports: async () => ({ kind: 'stale', value: { range: older, overview: mapGa4Overview(reports(), older) }, fetchedAt: 0, error: null }),
      countSubmissions: async (start) => {
        counted.push(start)
        return 1
      },
    }))
    expect(overview.provider.status).toBe('stale')
    expect(overview.period).toBe(7)
    expect(overview.range.to).toBe('2026-11-26')
    expect(counted[0]).toBe('2026-11-20T00:00:00.000Z')
  })

  it('answers with the period asked for even from a shared cached report', async () => {
    expect((await buildOverview(sources({ period: 'custom' }))).period).toBe('custom')
  })

  it('shows unknown instead of zero when a source fails, and flags a time zone mismatch', async () => {
    const overview = await buildOverview(sources({
      reports: async () => ({ kind: 'fresh', value: { range: RANGE, overview: { ...mapGa4Overview(reports(), RANGE), propertyTimeZone: 'Europe/Kyiv' } }, fetchedAt: 0 }),
      countSubmissions: async () => { throw new Error('db') },
      trackingEnabled: async () => { throw new Error('db') },
    }))
    expect(overview.metrics.formSubmissions.current).toBeNull()
    expect(overview.trackingEnabled).toBeNull()
    expect(overview.provider.timeZoneMismatch).toBe('Europe/Kyiv')
  })

  it('does not flag a mismatch for another name of the same zone', async () => {
    const overview = await buildOverview(sources({
      timeZone: 'Europe/Kyiv',
      reports: async () => ({ kind: 'fresh', value: { range: RANGE, overview: { ...mapGa4Overview(reports(), RANGE), propertyTimeZone: 'Europe/Kiev' } }, fetchedAt: 0 }),
    }))
    expect(overview.provider.timeZoneMismatch).toBeNull()
  })
})
