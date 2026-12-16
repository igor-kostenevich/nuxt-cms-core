import { cmsAuthGate } from '../auth/access'
import { ACCESS_PATH } from '../auth/paths'
import { ANALYTICS_STAFF_KEY } from '../primitives/analytics-state'

/**
 * Named middleware for /admin pages. It is not global: a global
 * middleware would ship auth code on every public route.
 *
 * A session without active CMS access goes to the access screen and is not
 * signed out: signing out here would also sign the person out of the site.
 */
export default defineNuxtRouteMiddleware(async (to) => {
  const { ensure } = useCmsAuth()
  const snapshot = await ensure()

  const decision = cmsAuthGate(to.path, to.fullPath, snapshot)

  if (decision.action === 'login') {
    return navigateTo({
      path: '/admin/login',
      query: { redirect: decision.redirect },
    })
  }

  if (decision.action === 'home') {
    return navigateTo('/')
  }

  if (decision.action === 'access') {
    return navigateTo(ACCESS_PATH)
  }

  // An active CMS user was let in (every /admin page, Edit Mode too): this
  // browser is staff, and the site does not track it — also after logout
  // (013). Only after the check: a visitor who opened /admin is not marked.
  if (import.meta.client && snapshot.user) {
    try {
      window.localStorage.setItem(ANALYTICS_STAFF_KEY, '1')
    }
    catch {
      // Storage blocked: the visits may be counted, nothing else breaks.
    }
  }
})
