import { JWT } from 'google-auth-library'
import type { CmsAnalyticsRange } from '../../../app/types/analytics'
import type { Ga4Credentials } from './credentials'
import { ga4OverviewRequests, mapGa4Overview, type Ga4Overview, type Ga4Report } from './ga4-reports'

/**
 * GA4 Data API over REST (013): google-auth-library signs the service
 * account's JWT and caches the access token; the reports are two plain
 * requests. Nothing of Google's error body or of the key is logged or
 * returned: callers only get the error kind.
 */

const API = 'https://analyticsdata.googleapis.com/v1beta'
const SCOPE = 'https://www.googleapis.com/auth/analytics.readonly'
const TIMEOUT_MS = 10_000
const TOKEN_DEADLINE_MS = 15_000

/** `request`: Google refused this request's arguments; the provider itself is fine. */
export type Ga4ErrorKind = 'misconfigured' | 'quota' | 'unavailable' | 'request'

export class Ga4Error extends Error {
  constructor(readonly kind: Ga4ErrorKind) {
    super(`GA4 Data API: ${kind}`)
  }
}

/** Google's error status → what the admin can act on. */
export function ga4ErrorKind(httpStatus: number, status: string | undefined): Ga4ErrorKind {
  if (status === 'RESOURCE_EXHAUSTED' || httpStatus === 429) {
    return 'quota'
  }

  if (status === 'INVALID_ARGUMENT' || (httpStatus === 400 && !status)) {
    return 'request'
  }

  if (['PERMISSION_DENIED', 'UNAUTHENTICATED', 'NOT_FOUND'].includes(status ?? '')
    || [401, 403, 404].includes(httpStatus)) {
    return 'misconfigured'
  }

  return 'unavailable'
}

// One client per key: it caches the access token. Server-wide and
// user-independent (the property's data, not a visitor's), so module scope is fine.
let cached: { key: string, client: JWT } | undefined

function clientFor(credentials: Ga4Credentials): JWT {
  const key = `${credentials.clientEmail}\n${credentials.privateKey}`

  if (cached?.key !== key) {
    cached = {
      key,
      client: new JWT({
        email: credentials.clientEmail,
        key: credentials.privateKey,
        scopes: [SCOPE],
        // The token request itself times out (the transport aborts it).
        transporterOptions: { timeout: TIMEOUT_MS },
      }),
    }
  }

  return cached.client
}

/**
 * The token, bounded in total: the library retries a failed token POST, so
 * besides the per-request timeout the whole wait is capped. On expiry the
 * caller gets `unavailable`; a late answer only refreshes the cached token.
 */
async function accessToken(credentials: Ga4Credentials): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Ga4Error('unavailable')), TOKEN_DEADLINE_MS)
  })

  try {
    const { token } = await Promise.race([clientFor(credentials).getAccessToken(), deadline])

    if (!token) {
      throw new Ga4Error('misconfigured')
    }

    return token
  }
  catch (error) {
    // A key Google rejects (revoked, wrong) is a setup problem; a deadline is not.
    throw error instanceof Ga4Error ? error : new Ga4Error('misconfigured')
  }
  finally {
    clearTimeout(timer)
  }
}

async function post<T>(url: string, body: unknown, token: string): Promise<T> {
  let response: Response

  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'authorization': `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  }
  catch {
    throw new Ga4Error('unavailable')
  }

  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: { status?: string } } | null
    throw new Ga4Error(ga4ErrorKind(response.status, payload?.error?.status))
  }

  return await response.json() as T
}

/**
 * The overview for exact dates. The batch and the countries report fail
 * independently: one failing leaves its part null (`partial`); both failing
 * throws the batch's error.
 */
export async function fetchGa4Overview(
  propertyId: string,
  credentials: Ga4Credentials,
  range: CmsAnalyticsRange,
  debug = false,
): Promise<Ga4Overview> {
  const token = await accessToken(credentials)
  const property = `${API}/properties/${propertyId}`
  const requests = ga4OverviewRequests(range, debug)
  const [batch, countries] = await Promise.allSettled([
    post<{ reports?: Ga4Report[] }>(`${property}:batchRunReports`, { requests: requests.batch }, token),
    post<Ga4Report>(`${property}:runReport`, requests.countries, token),
  ])

  if (batch.status === 'rejected' && countries.status === 'rejected') {
    throw batch.reason
  }

  const reports = batch.status === 'fulfilled' ? batch.value.reports ?? [] : null
  const [summary = {}, series = {}, pages = {}, channels = {}, devices = {}] = reports ?? []
  const overview = mapGa4Overview({
    ...(reports ? { summary, series, pages, channels, devices } : {}),
    ...(countries.status === 'fulfilled' ? { countries: countries.value } : {}),
  }, range)

  if (debug && overview.tokensRemaining !== null) {
    console.info(`[cms] GA4 tokens remaining today: ${overview.tokensRemaining}`)
  }

  return overview
}
