import { cleanLocation, cleanReferrer, isAdminPath, isExcludedPath } from './analytics-url'

/**
 * Public tracking of the site with the GA4 tag (013). One state, one check:
 * every way in — start, navigation, consent, the owner's switch — ends in
 * `evaluate()`, which compares `canTrack` with what is running.
 *
 *   canTrack = measurement ID && owner's switch on && consent
 *              && not CMS staff && not /admin && not an excluded path
 *
 * - The tag script is inserted at most once per page life, and only when
 *   tracking is allowed. Until it has loaded nothing is queued for Google, so
 *   a refusal while it loads sends nothing.
 * - Page views belong to navigations: each navigation is sent once (a repeated
 *   consent does not resend it), and A → B → A is three views.
 * - Stopping: first `ga-disable-<id>` (Google stops sending), then consent
 *   `denied`, then, for a withdrawn consent, the `_ga` cookies are removed.
 *   Google's own automatic events of an already loaded tag are guaranteed to
 *   stop only after a reload; the documentation says so.
 */

export type AnalyticsConsent = 'unknown' | 'granted' | 'denied'

type Gtag = (...args: unknown[]) => void

export interface TrackerWindow {
  dataLayer?: unknown[]
  gtag?: Gtag
  [key: `ga-disable-${string}`]: boolean | undefined
}

export interface TrackerDeps {
  measurementId: string
  /** `analytics.consent === 'required'`. */
  consentRequired: boolean
  exclude: readonly string[]
  win: TrackerWindow
  origin: string
  /** document.referrer of the first page. */
  referrer: string
  isStaff: () => boolean
  loadScript: (src: string) => Promise<void>
  deleteCookies: () => void
}

interface Navigation {
  id: number
  path: string
  location: string
  referrer: string
}

export function createAnalyticsTracker(deps: TrackerDeps) {
  const disableKey = `ga-disable-${deps.measurementId}` as const
  let enabled: boolean | null = null
  let consent: AnalyticsConsent = 'unknown'
  let script: 'none' | 'loading' | 'loaded' | 'failed' = 'none'
  let configured = false
  let active = false
  let navigation: Navigation | null = null
  let navigationCount = 0
  let sentNavigation = 0
  let lastPublicLocation: string | null = null
  let title = ''
  // A navigation to /admin or an excluded path has started: stop now, before
  // the new address is in the browser, and stay stopped until it settles.
  let blocked = false

  function consentAllows(): boolean {
    return consent === 'granted' || (consent === 'unknown' && !deps.consentRequired)
  }

  function canTrack(): boolean {
    return Boolean(deps.measurementId)
      && enabled === true
      && consentAllows()
      && !deps.isStaff()
      && !blocked
      && navigation !== null
      && !isAdminPath(navigation.path)
      && !isExcludedPath(navigation.path, deps.exclude)
  }

  function gtag(...args: unknown[]) {
    deps.win.gtag?.(...args)
  }

  function ensureGtag() {
    deps.win.dataLayer = deps.win.dataLayer ?? []
    const layer = deps.win.dataLayer
    // gtag.js reads `arguments` objects from the data layer, not arrays.
    deps.win.gtag = deps.win.gtag ?? function gtagStub() {
      // eslint-disable-next-line prefer-rest-params
      layer.push(arguments)
    }
  }

  function isPrivate(path: string): boolean {
    return isAdminPath(path) || isExcludedPath(path, deps.exclude)
  }

  /**
   * The cleaned page of the current navigation, set for every following
   * event: Google's automatic events (session_start, user_engagement…) then
   * carry it instead of the browser's full address.
   */
  function setPage() {
    if (!navigation) {
      return
    }

    gtag('set', {
      page_location: navigation.location,
      page_referrer: navigation.referrer,
      page_title: title,
    })
  }

  function start() {
    // The very first command, before `js`: with a real property the tag sends
    // its own page_view on `config` despite `send_page_view: false` there, which
    // doubled every landing page. Only the global flag set ahead of `js` stops it
    // (013, checked against a GA4 property).
    if (!configured) {
      gtag('set', { send_page_view: false })
    }

    // The cleaned page first, then let the tag send.
    setPage()
    deps.win[disableKey] = false

    if (!configured) {
      gtag('js', new Date())
      gtag('consent', 'default', {
        analytics_storage: 'granted',
        ad_storage: 'denied',
        ad_user_data: 'denied',
        ad_personalization: 'denied',
      })
      gtag('config', deps.measurementId, {
        send_page_view: false,
        allow_google_signals: false,
        allow_ad_personalization_signals: false,
      })
      configured = true
    }
    else {
      gtag('consent', 'update', { analytics_storage: 'granted' })
    }

    active = true
  }

  function stop() {
    // Also while the script is loading: the flag is read when it starts.
    if (script !== 'none') {
      deps.win[disableKey] = true
    }

    if (active) {
      gtag('consent', 'update', { analytics_storage: 'denied' })
      active = false
    }
  }

  function sendPageView() {
    if (!active || !navigation || sentNavigation === navigation.id) {
      return
    }

    sentNavigation = navigation.id
    setPage()
    gtag('event', 'page_view', {
      page_location: navigation.location,
      page_referrer: navigation.referrer,
      page_title: title,
    })
  }

  function evaluate() {
    if (!canTrack()) {
      stop()

      if (consent === 'denied') {
        deps.deleteCookies()
      }

      return
    }

    if (script === 'none') {
      script = 'loading'
      ensureGtag()
      deps.loadScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(deps.measurementId)}`).then(
        () => {
          script = 'loaded'
          evaluate()
        },
        () => {
          script = 'failed'
        },
      )
      return
    }

    if (script !== 'loaded') {
      return
    }

    if (!active) {
      start()
    }

    sendPageView()
  }

  return {
    /** The owner's switch; null while unknown (not tracked). */
    setEnabled(value: boolean | null) {
      enabled = value
      evaluate()
    },
    setConsent(value: AnalyticsConsent) {
      consent = value
      evaluate()
    },
    /**
     * Before a route change: stop at once when it goes to /admin or an
     * excluded path. The current page stays as it is, so a cancelled
     * navigation can resume it (`cancelled`).
     */
    leaving(path: string) {
      if (isPrivate(path)) {
        blocked = true
        stop()
      }
    },
    /** The route change did not happen: back to the current page, checked again, without resending it. */
    cancelled() {
      blocked = false
      evaluate()
    },
    /** A finished navigation (also the first page). `href` is the full URL. */
    navigate(path: string, href: string) {
      const location = cleanLocation(href)
      const tracked = !isPrivate(path)
      const referrer = navigationCount === 0 ? cleanReferrer(deps.referrer, deps.origin) : (lastPublicLocation ?? '')
      navigationCount += 1
      navigation = { id: navigationCount, path, location, referrer }
      blocked = false

      if (tracked) {
        lastPublicLocation = location

        // Automatic events until the page view goes out use the new page.
        if (active) {
          setPage()
        }
      }
      else {
        stop()
      }
    },
    /** Sends the current navigation once the page has its title. */
    flush(pageTitle: string) {
      title = pageTitle
      evaluate()
    },
    /** For tests and diagnostics. */
    state: () => ({ enabled, consent, script, active, sentNavigation }),
  }
}

export type AnalyticsTracker = ReturnType<typeof createAnalyticsTracker>

/** The browser's `_ga` cookies of this measurement ID, on the host and its parent domains. */
export function deleteGaCookies(doc: Document, measurementId: string) {
  const names = ['_ga', `_ga_${measurementId.replace(/^G-/, '')}`]
  const parts = doc.location.hostname.split('.')
  const domains = [''].concat(parts.map((_, index) => parts.slice(index).join('.')).filter(domain => domain.includes('.')))

  for (const name of names) {
    for (const domain of domains) {
      doc.cookie = `${name}=; Max-Age=0; path=/${domain ? `; domain=.${domain}` : ''}`
    }
  }
}

export function loadScript(doc: Document, src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const element = doc.createElement('script')
    element.async = true
    element.src = src
    element.onload = () => resolve()
    element.onerror = () => reject(new Error('The analytics tag failed to load'))
    doc.head.appendChild(element)
  })
}
