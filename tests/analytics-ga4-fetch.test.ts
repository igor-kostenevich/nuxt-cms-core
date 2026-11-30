import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchGa4Overview, Ga4Error } from '../server/cms/analytics/ga4'
import { periodRange } from '../app/primitives/analytics-range'

const token = vi.hoisted(() => ({ get: vi.fn() }))

vi.mock('google-auth-library', () => ({
  JWT: class {
    getAccessToken() {
      return token.get()
    }
  },
}))

const RANGE = periodRange(7, '2026-11-28')
const CREDENTIALS = { clientEmail: 'cms@p.iam.gserviceaccount.com', privateKey: '-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----\n' }

const row = (dimension: string, ...metrics: number[]) => ({
  dimensionValues: [{ value: dimension }],
  metricValues: metrics.map(value => ({ value: String(value) })),
})

const BATCH = {
  reports: [
    { rows: [row('current', 10, 12, 30), row('previous', 8, 9, 20)] },
    { rows: [row('20261127', 10, 12, 30)] },
    { rows: [row('/', 30)] },
    { rows: [row('Direct', 12)] },
    { rows: [row('mobile', 12)] },
  ],
}
const COUNTRIES = { rows: [row('DE', 12)] }

function answer(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function stubGoogle(batch: () => Response, countries: () => Response) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith(':batchRunReports') ? batch() : countries())))
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  token.get.mockReset()
})

describe('fetchGa4Overview', () => {
  it('keeps the batch when countries fail', async () => {
    token.get.mockResolvedValue({ token: 't' })
    stubGoogle(() => answer(200, BATCH), () => answer(503, { error: { status: 'UNAVAILABLE' } }))
    const overview = await fetchGa4Overview('1', CREDENTIALS, RANGE)
    expect(overview).toMatchObject({ status: 'partial', incomplete: true, countries: null })
    expect(overview.metrics.visitors.current).toBe(10)
  })

  it('keeps countries when the batch fails', async () => {
    token.get.mockResolvedValue({ token: 't' })
    stubGoogle(() => answer(500, {}), () => answer(200, COUNTRIES))
    const overview = await fetchGa4Overview('1', CREDENTIALS, RANGE)
    expect(overview).toMatchObject({ status: 'partial', incomplete: true, series: null })
    expect(overview.countries).toEqual([{ key: 'DE', value: 12, share: 1 }])
  })

  it('throws the batch error when both fail', async () => {
    token.get.mockResolvedValue({ token: 't' })
    stubGoogle(() => answer(429, { error: { status: 'RESOURCE_EXHAUSTED' } }), () => answer(500, {}))
    await expect(fetchGa4Overview('1', CREDENTIALS, RANGE)).rejects.toMatchObject({ kind: 'quota' })
  })

  it('gives up on a token that does not come in time', async () => {
    vi.useFakeTimers()
    token.get.mockReturnValue(new Promise(() => {}))
    const pending = fetchGa4Overview('1', CREDENTIALS, RANGE)
    const check = expect(pending).rejects.toEqual(new Ga4Error('unavailable'))
    await vi.advanceTimersByTimeAsync(15_000)
    await check
  })

  it('reports a rejected key as a setup problem', async () => {
    token.get.mockRejectedValue(new Error('invalid_grant'))
    await expect(fetchGa4Overview('1', CREDENTIALS, RANGE)).rejects.toMatchObject({ kind: 'misconfigured' })
  })
})
