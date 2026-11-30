import { cmsConfig } from '#cms/config'
import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { getAuthUser, getSupabaseAuthClient } from '../../../../app/data/supabase-auth'
import { createFormsRepository } from '../../../../app/data/repositories/forms.repository'
import { rangeKey, selectRange, todayIn } from '../../../../app/primitives/analytics-range'
import { createReportCache } from '../../../cms/analytics/cache'
import { readGa4Setup } from '../../../cms/analytics/credentials'
import { fetchGa4Overview, Ga4Error } from '../../../cms/analytics/ga4'
import { buildOverview, type CachedReport } from '../../../cms/analytics/overview'

/**
 * GET /api/cms/analytics/overview (013): the Analytics screen.
 *   ?period=7|30|90 · ?from=YYYY-MM-DD&to=YYYY-MM-DD (1–365 days, until
 *   yesterday, not older than two years) · nothing = 30 days.
 * Dates are days of `analytics.timeZone`.
 *
 * Signed-in CMS user with analytics.view (checked by cms_can() under the
 * user's session, C-20) before anything else, the cache included. The GA4 key
 * stays here; the answer carries only the normalized overview, never Google's
 * errors. Private: no shared cache.
 */

const MINUTE = 60_000

// Per instance: up to 20 ranges, presets share entries with custom ranges of
// the same dates; a provider failure rests the whole provider (see cache.ts).
const cache = createReportCache<CachedReport>({
  ttlMs: 15 * MINUTE,
  maxEntries: 20,
  isComplete: report => !report.overview.incomplete,
  cooldownFor: (error) => {
    if (!(error instanceof Ga4Error)) {
      return 5 * MINUTE
    }

    return error.kind === 'request' ? 0 : error.kind === 'misconfigured' ? 15 * MINUTE : 5 * MINUTE
  },
})

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'private, no-store')

  const user = await getAuthUser(event)

  if (!user) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  }

  const client = getSupabaseAuthClient(event)
  const { data: allowed, error } = await client.rpc('cms_can', { requested: 'analytics.view' })

  if (error || allowed !== true) {
    throw createError({ statusCode: 403, statusMessage: 'Forbidden' })
  }

  const timeZone = cmsConfig.analytics.timeZone
  const selection = selectRange(getQuery(event), todayIn(timeZone))

  if (!selection.ok) {
    throw createError({ statusCode: 400, statusMessage: `Invalid range: ${selection.reason}` })
  }

  const config = useRuntimeConfig(event) as unknown as {
    public: { cms?: { analyticsMeasurementId?: string } }
    // Parsed from the environment: may be a number / an object (credentials.ts).
    cms?: { analyticsPropertyId?: unknown, analyticsCredentials?: unknown }
  }
  const setup = readGa4Setup(config.cms?.analyticsPropertyId, config.cms?.analyticsCredentials)
  const forms = createFormsRepository(event)
  const { period, range } = selection

  return await buildOverview({
    period,
    range,
    timeZone,
    setup,
    trackingConfigured: Boolean(config.public.cms?.analyticsMeasurementId),
    reports: () => cache.get(
      rangeKey(range),
      async () => {
        if (setup.status !== 'ready') {
          throw new Ga4Error('misconfigured')
        }

        return { range, overview: await fetchGa4Overview(setup.propertyId, setup.credentials, range, cmsConfig.debug) }
      },
      period === 'custom' ? undefined : `preset:${period}`,
    ),
    countSubmissions: (start, end) => forms.countByRange(start, end),
    trackingEnabled: async () => {
      const { data, error: readError } = await client
        .from('cms_site_settings')
        .select('analytics_enabled')
        .eq('id', 1)
        .single()

      if (readError) {
        throw readError
      }

      return data.analytics_enabled
    },
  })
})
