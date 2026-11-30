import { useNuxtApp } from '#imports'
import { useCmsAnalyticsConsent } from '../primitives/analytics-state'
import type { AnalyticsTracker } from '../primitives/analytics-tracker'

/**
 * The site's side of analytics consent (013). The site's cookie banner calls
 * `setConsent('granted' | 'denied')` with the visitor's choice — on every page
 * load, from wherever the banner keeps it; Core does not store it.
 *
 * With `analytics.consent: 'required'` (default) nothing is tracked until
 * `granted`. An explicit `denied` stops tracking in both modes. After a
 * withdrawal Google's automatic events of an already loaded tag are
 * guaranteed to stop only after a page reload.
 *
 * Safe without analytics: without a measurement ID it only records the choice.
 */

export function useCmsAnalytics() {
  const nuxtApp = useNuxtApp()
  const consent = useCmsAnalyticsConsent()

  function setConsent(value: 'granted' | 'denied') {
    consent.value = value
    ;(nuxtApp.$cmsAnalytics as AnalyticsTracker | undefined)?.setConsent(value)
  }

  return { consent, setConsent }
}
