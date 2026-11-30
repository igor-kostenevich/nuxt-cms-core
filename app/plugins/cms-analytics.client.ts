import { cmsConfig } from '#cms/config'
import { defineNuxtPlugin, injectHead, useRouter, useRuntimeConfig } from '#imports'
import { createSettingsRepository } from '../data/repositories/settings.repository'
import { createAnalyticsTracker, deleteGaCookies, loadScript, type TrackerWindow } from '../primitives/analytics-tracker'
import { ANALYTICS_STAFF_KEY, useCmsAnalyticsConsent } from '../primitives/analytics-state'

/**
 * GA4 tracking of the public site (013). Does nothing without a measurement
 * ID (set it for production only) or in development. Everything else — the
 * owner's switch, consent, CMS staff, /admin, excluded paths — is decided by
 * the tracker (app/primitives/analytics-tracker.ts) on every change.
 *
 * Public Runtime: no admin code here. The tag is an external script loaded
 * only when tracking is allowed.
 */
export default defineNuxtPlugin((nuxtApp) => {
  const measurementId = (useRuntimeConfig().public.cms as { analyticsMeasurementId?: string } | undefined)?.analyticsMeasurementId ?? ''

  if (!measurementId || import.meta.dev) {
    return
  }

  const consent = useCmsAnalyticsConsent()
  const tracker = createAnalyticsTracker({
    measurementId,
    consentRequired: cmsConfig.analytics.consent === 'required',
    exclude: cmsConfig.analytics.exclude,
    win: window as unknown as TrackerWindow,
    origin: window.location.origin,
    referrer: document.referrer,
    isStaff: () => {
      try {
        return window.localStorage.getItem(ANALYTICS_STAFF_KEY) === '1'
      }
      catch {
        return false
      }
    },
    loadScript: src => loadScript(document, src),
    deleteCookies: () => deleteGaCookies(document, measurementId),
  })

  tracker.setConsent(consent.value)
  nuxtApp.provide('cmsAnalytics', tracker)

  const router = useRouter()
  let fallback: ReturnType<typeof setTimeout> | undefined
  let mounted = false
  // A navigation whose page has rendered but whose title may not be written yet.
  let awaitingTitle = false

  function finish() {
    awaitingTitle = false
    clearTimeout(fallback)
    tracker.flush(document.title)
  }

  router.beforeEach((to) => {
    tracker.leaving(to.path)
  })

  router.afterEach((to, from, failure) => {
    // The first page is handled on mount. A new page is a new path: a change
    // of only the query (filters, paging) or the hash is not a page view.
    if (failure) {
      // Cancelled or redirected away: the current page goes on (checked again).
      tracker.cancelled()
      return
    }

    if (!mounted || to.path === from.path) {
      return
    }

    tracker.navigate(to.path, window.location.origin + to.fullPath)
    // The new page's title is written by the head manager after the page
    // renders: send when it has rendered the head, or soon after when the
    // route changes no head at all.
    awaitingTitle = true
    clearTimeout(fallback)
    fallback = setTimeout(finish, 1500)
  })

  nuxtApp.hook('page:finish', () => {
    if (awaitingTitle) {
      clearTimeout(fallback)
      // page:finish comes before the head is written; wait for it a little.
      fallback = setTimeout(finish, 500)
    }
  })

  injectHead(nuxtApp)?.hooks?.hook('dom:rendered', () => {
    if (awaitingTitle) {
      finish()
    }
  })

  nuxtApp.hook('app:mounted', async () => {
    mounted = true
    tracker.navigate(router.currentRoute.value.path, window.location.href)
    tracker.flush(document.title)

    // The owner's switch: from the settings the page already loaded, else one
    // read. Unknown (the read failed) means no tracking.
    const loaded = Object.entries(nuxtApp.payload.data)
      .find(([key]) => key.startsWith('cms:site-settings:'))?.[1] as { analyticsEnabled?: boolean } | undefined

    if (typeof loaded?.analyticsEnabled === 'boolean') {
      tracker.setEnabled(loaded.analyticsEnabled)
      return
    }

    try {
      const settings = await createSettingsRepository().get()
      tracker.setEnabled(settings.analyticsEnabled)
    }
    catch {
      tracker.setEnabled(null)
    }
  })
})
