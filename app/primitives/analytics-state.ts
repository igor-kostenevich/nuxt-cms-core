import { useState } from '#imports'
import type { AnalyticsConsent } from './analytics-tracker'

/** localStorage key that marks a browser of CMS staff: their visits are not tracked (013). */
export const ANALYTICS_STAFF_KEY = 'cms:staff'

/** The visitor's consent as the site last reported it (`useCmsAnalytics().setConsent`). */
export function useCmsAnalyticsConsent() {
  return useState<AnalyticsConsent>('cms:analytics-consent', () => 'unknown')
}
