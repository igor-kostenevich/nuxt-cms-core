import { CMS_LOCALE_PATTERN } from '../../../../src/config'
import { createError, defineEventHandler, getQuery, setResponseHeaders } from 'h3'
import { isActiveCmsMember } from '../../../cms/maintenance/member'
import { buildMaintenancePage } from '../../../cms/maintenance/page-response'

/**
 * GET /api/cms/maintenance/preview[?locale=uk] (025): «What visitors will see».
 * The maintenance page with the saved settings, whatever the state of the
 * site, for an active CMS member only. 200, private, noindex; changes nothing.
 * `?locale=` counts only for an active language of the site.
 */
export default defineEventHandler(async (event) => {
  setResponseHeaders(event, {
    'cache-control': 'private, no-store',
    'x-robots-tag': 'noindex',
  })

  let member: boolean

  try {
    member = await isActiveCmsMember(event)
  } catch {
    throw createError({ statusCode: 503, statusMessage: 'Service Unavailable' })
  }

  if (!member) {
    throw createError({ statusCode: 403, statusMessage: 'Forbidden' })
  }

  const locale = getQuery(event).locale
  const html = await buildMaintenancePage({
    event,
    path: '/',
    preview: { locale: typeof locale === 'string' && CMS_LOCALE_PATTERN.test(locale) ? locale : null },
  })

  setResponseHeaders(event, { 'content-type': 'text/html; charset=utf-8' })
  return html
})
