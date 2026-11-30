/**
 * What the public site tells Google about a page (013): the page address
 * without query and hash, except the campaign tags GA4 uses to tell traffic
 * sources apart. Path segments, titles and the UTM values themselves are not
 * cleaned: private routes are excluded with `analytics.exclude` instead.
 */

const KEPT_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign'] as const

/** A language segment in front of a path: `uk`, `en-GB`, `zh-Hant`. */
const LOCALE_SEGMENT = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i

export function cleanLocation(href: string): string {
  try {
    const url = new URL(href)
    const kept = new URLSearchParams()

    for (const name of KEPT_PARAMS) {
      const value = url.searchParams.get(name)

      if (value !== null) {
        kept.set(name, value)
      }
    }

    const query = kept.toString()
    return `${url.origin}${url.pathname}${query ? `?${query}` : ''}`
  }
  catch {
    return ''
  }
}

/** origin + path of another site; '' for the site itself, nothing, or garbage. */
export function cleanReferrer(referrer: string, ownOrigin: string): string {
  try {
    const url = new URL(referrer)

    if (url.origin === ownOrigin || !/^https?:$/.test(url.protocol)) {
      return ''
    }

    return `${url.origin}${url.pathname}`
  }
  catch {
    return ''
  }
}

/**
 * Path as the router sees it, for the privacy checks only (never for the URL
 * sent to Google): vue-router matches case-insensitively and decodes the path,
 * so `/Admin` and `/%61dmin` reach the admin. null = malformed encoding.
 */
function normalizePath(path: string): string | null {
  try {
    return decodeURIComponent(path).toLowerCase()
  }
  catch {
    return null
  }
}

function normalizePrefix(prefix: string): string {
  try {
    return decodeURIComponent(prefix).toLowerCase()
  }
  catch {
    return prefix.toLowerCase()
  }
}

function startsWithSegments(path: string, prefix: string): boolean {
  const base = prefix.replace(/\/+$/, '')
  return path === base || path.startsWith(`${base}/`)
}

/**
 * `/admin` and everything under it: Core's admin, Edit Mode included.
 * Case and URL encoding are ignored; a malformed path counts as private.
 */
export function isAdminPath(path: string): boolean {
  const normalized = normalizePath(path)
  return normalized === null || startsWithSegments(normalized, '/admin')
}

/**
 * A path under one of the prefixes, whole segments only (`/account` covers
 * `/account/orders`, not `/accounts`), also behind one language segment
 * (`/uk/account`). A translated address (`/uk/kabinet`) is its own prefix.
 * Case and URL encoding are ignored; a malformed path counts as excluded, so
 * nothing is tracked for it.
 */
export function isExcludedPath(path: string, prefixes: readonly string[]): boolean {
  const normalized = normalizePath(path)

  if (normalized === null) {
    return true
  }

  const [, first = '', ...rest] = normalized.split('/')
  const unprefixed = LOCALE_SEGMENT.test(first) && rest.length > 0 ? `/${rest.join('/')}` : null

  return prefixes.map(normalizePrefix).some(prefix =>
    startsWithSegments(normalized, prefix) || (unprefixed !== null && startsWithSegments(unprefixed, prefix)))
}
