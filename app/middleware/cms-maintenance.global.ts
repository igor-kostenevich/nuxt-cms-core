import { createSettingsRepository } from '../data/repositories/settings.repository'
import { createNavigationFlagCheck, MAINTENANCE_NAVIGATION_TIMEOUT_MS, maintenanceNavigationAction, sameOriginReload } from '../primitives/maintenance-navigation'

/**
 * Site availability in the Nuxt app (025, C-140). The server gate decides who
 * sees the site; this keeps open tabs honest about it.
 *
 * Server: the gate let an active member through a closed site
 * (`event.context.cmsMaintenance`); the state of this request says so. Not in
 * a render of Nitro's route cache, which serves later visitors too.
 *
 * Client (maintenanceNavigationAction): a member's change of the path is a
 * full page load, so the server answers it; a change of the query only stays
 * in the page. A visitor's tab asks anonymously, at most every 15 s, whether
 * the site was closed when the path or the query changes, and reloads if so
 * (the maintenance page). Nothing happens on hydration, under `/admin` or when
 * only the hash changes. No polling.
 */

const STATE_KEY = 'cms:maintenance'
let check: (() => Promise<boolean>) | undefined

export default defineNuxtRouteMiddleware(async (to, from) => {
  if (import.meta.server) {
    const context = useRequestEvent()?.context as Record<string, unknown> | undefined

    if (context?.cmsMaintenance && !context.cache) {
      useState(STATE_KEY, () => true)
    }

    return
  }

  const nuxtApp = useNuxtApp()
  const member = useState<boolean>(STATE_KEY, () => false)
  const action = maintenanceNavigationAction({
    to,
    from: from ?? null,
    hydrating: nuxtApp.isHydrating === true,
    member: member.value,
    prerenderedPath: nuxtApp.payload.prerenderedAt ? nuxtApp.payload.path : null,
  })

  if (action === 'none') {
    return
  }

  if (action === 'check') {
    const repository = createSettingsRepository()
    check ??= createNavigationFlagCheck(() => repository.getMaintenanceMode(AbortSignal.timeout(MAINTENANCE_NAVIGATION_TIMEOUT_MS)))

    if (!await check()) {
      return
    }
  }

  const target = sameOriginReload(useRouter().resolve(to).href, window.location.origin)

  if (!target) {
    return
  }

  return navigateTo(target, { external: true })
})
