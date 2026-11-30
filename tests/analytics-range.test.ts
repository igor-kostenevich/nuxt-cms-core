import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLatestLoader } from '../app/admin/analytics-loader'
import { localDay } from '../app/admin/dates'
import { customRange, daysInclusive, isIsoDate, rangeKey, sameTimeZone, selectRange, yearsBefore } from '../app/primitives/analytics-range'

const TODAY = '2026-11-28'

describe('custom range selection', () => {
  it('accepts 1 and 365 days and refuses 366', () => {
    expect(selectRange({ from: '2026-11-27', to: '2026-11-27' }, TODAY)).toMatchObject({ ok: true, period: 'custom' })
    expect(selectRange({ from: '2025-11-28', to: '2026-11-27' }, TODAY)).toMatchObject({ ok: true })
    expect(daysInclusive('2025-11-28', '2026-11-27')).toBe(365)
    expect(selectRange({ from: '2025-11-27', to: '2026-11-27' }, TODAY)).toEqual({ ok: false, reason: 'too_long' })
  })

  it('refuses non-dates, the future, today, the wrong order and dates older than two years', () => {
    expect(selectRange({ from: '2026-02-30', to: '2026-03-01' }, TODAY)).toEqual({ ok: false, reason: 'date' })
    expect(selectRange({ from: '2026-1-01', to: '2026-01-02' }, TODAY)).toEqual({ ok: false, reason: 'date' })
    expect(selectRange({ from: '2026-11-20', to: '2026-11-28' }, TODAY)).toEqual({ ok: false, reason: 'future' })
    expect(selectRange({ from: '2026-11-20', to: '2026-12-01' }, TODAY)).toEqual({ ok: false, reason: 'future' })
    expect(selectRange({ from: '2026-11-20', to: '2026-11-10' }, TODAY)).toEqual({ ok: false, reason: 'order' })
    expect(selectRange({ from: '2024-11-27', to: '2024-12-01' }, TODAY)).toEqual({ ok: false, reason: 'too_old' })
    expect(selectRange({ from: '2024-11-28', to: '2024-12-01' }, TODAY)).toMatchObject({ ok: true })
  })

  it('refuses mixed, partial and repeated parameters; nothing is 30 days', () => {
    expect(selectRange({ period: '7', from: '2026-11-01', to: '2026-11-02' }, TODAY)).toEqual({ ok: false, reason: 'both' })
    expect(selectRange({ from: '2026-11-01' }, TODAY)).toEqual({ ok: false, reason: 'incomplete' })
    expect(selectRange({ from: ['2026-11-01', '2026-11-02'], to: '2026-11-03' }, TODAY)).toEqual({ ok: false, reason: 'repeated' })
    expect(selectRange({ period: '14' }, TODAY)).toEqual({ ok: false, reason: 'period' })
    expect(selectRange({ period: '7.0' }, TODAY)).toEqual({ ok: false, reason: 'period' })
    expect(selectRange({}, TODAY)).toMatchObject({ ok: true, period: 30, range: { from: '2026-10-29', to: '2026-11-27' } })
  })

  it('handles leap years', () => {
    expect(isIsoDate('2024-02-29')).toBe(true)
    expect(isIsoDate('2026-02-29')).toBe(false)
    expect(yearsBefore('2028-02-29', 2)).toBe('2026-02-28')
    expect(customRange('2024-02-28', '2024-03-01')).toEqual({
      from: '2024-02-28', to: '2024-03-01', previousFrom: '2024-02-25', previousTo: '2024-02-27',
    })
  })

  it('makes the previous period the same length, ending the day before', () => {
    expect(customRange('2026-11-01', '2026-11-10')).toEqual({
      from: '2026-11-01', to: '2026-11-10', previousFrom: '2026-10-22', previousTo: '2026-10-31',
    })
    expect(customRange('2026-03-29', '2026-03-29').previousTo).toBe('2026-03-28')
  })

  it('gives a preset and the same custom dates one cache key', () => {
    const preset = selectRange({ period: '7' }, TODAY)
    const same = selectRange({ from: '2026-11-21', to: '2026-11-27' }, TODAY)
    expect(preset.ok && same.ok && rangeKey(preset.range) === rangeKey(same.range)).toBe(true)
  })
})

describe('same time zone for reporting', () => {
  it('treats Google\'s Europe/Kiev and the config\'s Europe/Kyiv as one zone', () => {
    expect(sameTimeZone('Europe/Kiev', 'Europe/Kyiv')).toBe(true)
    expect(sameTimeZone('Europe/Kyiv', 'Europe/Kyiv')).toBe(true)
    expect(sameTimeZone('Asia/Calcutta', 'Asia/Kolkata')).toBe(true)
  })

  it('tells different zones apart, also by daylight saving rules', () => {
    expect(sameTimeZone('Europe/Kyiv', 'UTC')).toBe(false)
    expect(sameTimeZone('Europe/Kyiv', 'Europe/Warsaw')).toBe(false)
    expect(sameTimeZone('Europe/London', 'Africa/Abidjan')).toBe(false)
    expect(sameTimeZone('America/New_York', 'America/Phoenix')).toBe(false)
  })

  it('never matches an unknown name', () => {
    expect(sameTimeZone('Europe/Nowhere', 'UTC')).toBe(false)
    expect(sameTimeZone('Europe/Kyiv', 'not a zone')).toBe(false)
  })
})

describe('calendar days in the browser time zone', () => {
  const original = process.env.TZ
  afterEach(() => {
    process.env.TZ = original
  })

  it.each(['Pacific/Honolulu', 'Pacific/Kiritimati'])('keeps the same day in %s', (zone) => {
    process.env.TZ = zone
    const day = localDay('2026-11-27')!
    expect([day.getFullYear(), day.getMonth() + 1, day.getDate()]).toEqual([2026, 11, 27])
  })
})

describe('latest-wins loader', () => {
  it('keeps only the latest answer and does not repeat a loading selection', async () => {
    const resolvers = new Map<string, (value: string) => void>()
    const fetch = vi.fn((selection: { period: number }) => new Promise<string>((resolve) => {
      resolvers.set(String(selection.period), resolve)
    }))
    const shown: string[] = []
    const loader = createLatestLoader(fetch, { start: () => {}, done: value => shown.push(value), fail: () => {} })

    void loader.load({ period: 7 })
    void loader.load({ period: 7 })
    expect(fetch).toHaveBeenCalledTimes(1)

    const last = loader.load({ period: 30 })
    resolvers.get('30')!('thirty')
    await last
    resolvers.get('7')!('seven')
    await Promise.resolve()
    expect(shown).toEqual(['thirty'])
  })
})
