import { cmsPublicAssets } from '#cms/public-assets'
import { defineEventHandler, getQuery, setResponseHeaders, setResponseStatus, type H3Event } from 'h3'
import { forgetSupabaseAuthClient } from '../../app/data/supabase-auth'
import type { CmsMaintenanceRequestContext } from '../../app/types/maintenance'
import { classifyMaintenanceRequest } from '../cms/maintenance/classify'
import { MAINTENANCE_CONTEXT_KEY, MAINTENANCE_PASSED_KEY, MAINTENANCE_RETRY_AFTER, readMaintenanceFlag, requestContextOf, throttledWarn, type CmsMaintenanceContext } from '../cms/maintenance/gate'
import { isActiveCmsMember } from '../cms/maintenance/member'
import { buildMaintenancePage } from '../cms/maintenance/page-response'

/**
 * The maintenance gate (025, C-140). While the site is closed, a visitor gets
 * the maintenance page with 503 at the address they asked for (no redirect,
 * no noindex); active CMS members see the site. The admin, `/api/**`, build
 * assets, files of `public/`, `robots.txt` and `/.well-known/**` always pass
 * (server/cms/maintenance/classify.ts); a site lets more through with the
 * `cms:maintenance:request` hook. Route rules (redirects, headers) and
 * prerendered files are served before this middleware.
 */

const assets = new Set(cmsPublicAssets)
const warnMembership = throttledWarn()

export default defineEventHandler(async (event) => {
  // Nuxt renders an error page by a request to itself; it is looked at on its
  // own (plainErrorWhileClosed).
  if (event.path.startsWith('/__nuxt_error')) {
    return plainErrorWhileClosed(event)
  }

  // A request the server makes to itself for a request this gate already let
  // through ($fetch during SSR) carries that request's context. Having
  // `__unenv__` alone proves nothing: on presets such as Netlify every
  // visitor's request comes in that way.
  if (requestContextOf(event)?.[MAINTENANCE_PASSED_KEY] === true) {
    return
  }

  const kind = classifyMaintenanceRequest(event.path, {
    assets,
    buildAssetsDir: useRuntimeConfig(event).app.buildAssetsDir,
    dev: import.meta.dev,
  })

  if (!await readMaintenanceFlag()) {
    return
  }

  const path = event.path.split('?', 1)[0] ?? '/'
  const context: CmsMaintenanceRequestContext = { event, path, kind, decision: kind === 'pass' ? 'pass' : 'gate' }

  try {
    await useNitroApp().hooks.callHook('cms:maintenance:request', context)
  } catch (cause) {
    console.error('[nuxt-cms-core] maintenance: the cms:maintenance:request hook failed; Core decides:', cause instanceof Error ? cause.message : 'unknown error')
    context.decision = kind === 'pass' ? 'pass' : 'gate'
  }

  if (context.decision === 'pass') {
    markPassed(event)
    return
  }

  let member = false

  try {
    member = await isActiveCmsMember(event)
  } catch (cause) {
    warnMembership(`the CMS membership could not be checked (${cause instanceof Error ? cause.message : 'unknown error'}); the maintenance page is shown.`)
  }

  // A page under a cache route rule renders for the cache too: without the
  // member's session (see forgetSupabaseAuthClient).
  if (getRouteRules(event).cache) {
    forgetSupabaseAuthClient(event)
  }

  if (member) {
    // The response must not reach a shared cache (server/plugins/cms-maintenance.ts).
    (event.context as Record<string, unknown>)[MAINTENANCE_CONTEXT_KEY] = { active: true } satisfies CmsMaintenanceContext
    markPassed(event)
    return
  }

  setResponseStatus(event, 503)
  setResponseHeaders(event, {
    'retry-after': MAINTENANCE_RETRY_AFTER,
    'cache-control': 'no-store',
    'content-type': 'text/html; charset=utf-8',
  })

  return buildMaintenancePage({ event, path })
})

function markPassed(event: H3Event) {
  (event.context as Record<string, unknown>)[MAINTENANCE_PASSED_KEY] = true
}

/**
 * While the site is closed, an error page is plain text for anyone but an
 * active member: a missing `robots.txt` or `/.well-known/…` file, an unknown
 * `/admin/…` path or a GET on a webhook a site lets through would otherwise
 * show the site's own `error.vue` — its layout and its client plugins — to a
 * visitor. Nuxt renders an error page by a request to `/__nuxt_error` with the
 * visitor's headers; what is returned here becomes the original answer.
 */
async function plainErrorWhileClosed(event: H3Event): Promise<string | undefined> {
  if (!await readMaintenanceFlag()) {
    return undefined
  }

  try {
    if (await isActiveCmsMember(event)) {
      return undefined
    }
  } catch {
    // Unknown: as for a visitor.
  }

  const query = getQuery(event)
  const status = Number(query.statusCode ?? query.status)
  const code = Number.isInteger(status) && status >= 400 && status < 600 ? status : 500

  // A page the renderer refused while the site is closed (server/plugins/cms-maintenance.ts).
  if (code === 503) {
    const url = typeof query.url === 'string' ? query.url : '/'

    setResponseStatus(event, 503)
    setResponseHeaders(event, {
      'retry-after': MAINTENANCE_RETRY_AFTER,
      'cache-control': 'no-store',
      'content-type': 'text/html; charset=utf-8',
    })

    return buildMaintenancePage({ event, path: url.split('?', 1)[0] || '/' })
  }

  setResponseStatus(event, code)
  setResponseHeaders(event, {
    'cache-control': 'no-store',
    'content-type': 'text/plain; charset=utf-8',
  })

  return code === 404 ? 'Not Found' : 'Error'
}
