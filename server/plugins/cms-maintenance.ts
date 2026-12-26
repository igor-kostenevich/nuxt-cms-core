import { createError, setResponseHeader } from 'h3'
import { normalizeRequestPath, refusedRenderStatus } from '../cms/maintenance/classify'
import { MAINTENANCE_CONTEXT_KEY, readMaintenanceFlag, requestContextOf } from '../cms/maintenance/gate'
import { isActiveCmsMember } from '../cms/maintenance/member'

/**
 * Two guards of the maintenance gate (025) after the middleware.
 *
 * - A member's page while the site is closed is personal: its HTML, payload
 *   and a refreshed session cookie must not reach a shared cache. Set last,
 *   after the renderer and Nitro's route cache, which would otherwise write
 *   `s-maxage` from an `swr` / `cache` route rule over it.
 * - The Nuxt renderer renders a page of the site only for an active member
 *   while the site is closed. An address the gate lets through without a
 *   member check (`/api/…`, `/.well-known/…`, `robots.txt`, one a site opened
 *   by hook) is meant for a file or a server route; when none answers it, a
 *   catch-all page of the site (`[[locale]]/…`) would otherwise render it.
 *   The admin renders as always (`cms-auth` decides); an active member sees
 *   what the open site would show. The refusal becomes the maintenance page,
 *   or a plain 404 for a missing `robots.txt` / `/.well-known/…` file
 *   (server/middleware/cms-maintenance.ts).
 */
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('beforeResponse', (event) => {
    if ((event.context as Record<string, unknown>)[MAINTENANCE_CONTEXT_KEY]) {
      setResponseHeader(event, 'cache-control', 'private, no-store')
    }
  })

  nitroApp.hooks.hook('render:route', async (_route, { event }) => {
    if (event.path.startsWith('/__nuxt_error')) {
      return
    }

    const member = (event.context as Record<string, unknown>)[MAINTENANCE_CONTEXT_KEY] ?? requestContextOf(event)?.[MAINTENANCE_CONTEXT_KEY]
    // Lower case only, as the gate (classify.ts): another case may be a site page.
    const path = normalizeRequestPath(event.path)

    if (member || path === '/admin' || path?.startsWith('/admin/') || !await readMaintenanceFlag()) {
      return
    }

    // Passed by its address, not checked yet: a member sees the site as is.
    if (await isActiveCmsMember(event).catch(() => false)) {
      return
    }

    const status = refusedRenderStatus(event.path)
    throw createError({ statusCode: status, statusMessage: status === 404 ? 'Not Found' : 'Service Unavailable' })
  })
})
