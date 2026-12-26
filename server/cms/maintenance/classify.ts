/**
 * Which requests the maintenance gate (025, C-140) looks at.
 *
 * `pass` goes on untouched whatever the flag; `page` is what a visitor sees
 * (pages, unknown addresses, payloads, islands, server routes of the site
 * outside `/api`) and is closed to everyone but active CMS members.
 *
 * A wrong `pass` opens the site, a wrong `page` only shows the maintenance
 * page: anything ambiguous is `page`. So a prefix is matched on the address as
 * it was sent, never on a decoded one — the router of the site does not decode
 * `/%61dmin` into `/admin` either, and would hand it to a catch-all page.
 * Repeated or trailing slashes do not matter, as in vue-router. Case does,
 * for the admin only: `/admin` in lower case is Core's (its catch-all answers
 * any address under it); with case-sensitive routing a site page could answer
 * `/ADMIN/about`, so another case is a page, never a pass.
 */

export type MaintenanceKind = 'pass' | 'page'

export interface MaintenanceClassifyOptions {
  /** Exact paths of the files in `public/` of all layers (built by the module). */
  assets: ReadonlySet<string>
  /** `app.buildAssetsDir`, e.g. `/_nuxt/`. */
  buildAssetsDir: string
  /** The dev server: its own service paths (Vite, devtools) pass. */
  dev?: boolean
}

/** Service paths of the dev server only (Vite, Nuxt DevTools). */
const DEV_PREFIXES = ['/__nuxt_devtools__', '/__nuxt_vite_node__', '/_vfs', '/__open-in-editor']

/**
 * The path with repeated and trailing slashes removed, case kept; null when it
 * could mean another address than it shows (an encoded slash or backslash,
 * a `.` / `..` segment, a protocol-relative `//host`).
 */
export function normalizeRequestPath(raw: string): string | null {
  const path = raw.split(/[?#]/, 1)[0] ?? ''

  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\') || /%(2f|5c)/i.test(path)) {
    return null
  }

  const segments = path.split('/').filter(segment => segment !== '')

  if (segments.some(isDotSegment)) {
    return null
  }

  return `/${segments.join('/')}`
}

function isDotSegment(segment: string): boolean {
  let decoded: string

  try {
    decoded = decodeURIComponent(segment)
  } catch {
    return true
  }

  return decoded === '.' || decoded === '..'
}

function isUnder(lower: string, prefix: string): boolean {
  return lower === prefix || lower.startsWith(`${prefix}/`)
}

/**
 * Whatever the method: the renderer answers OPTIONS or HEAD on a page with the
 * page itself, so a preflight is only free under `/api` or a path a site opens
 * by hook.
 */
export function classifyMaintenanceRequest(
  rawPath: string,
  options: MaintenanceClassifyOptions,
): MaintenanceKind {
  const path = normalizeRequestPath(rawPath)

  if (path === null) {
    return 'page'
  }

  const lower = path.toLowerCase()
  const buildAssets = normalizeRequestPath(options.buildAssetsDir)?.toLowerCase()

  if (
    isUnder(path, '/admin')
    || isUnder(lower, '/api')
    || isUnder(lower, '/.well-known')
    || lower === '/robots.txt'
    || (buildAssets && buildAssets !== '/' && isUnder(lower, buildAssets))
    || options.assets.has(path)
  ) {
    return 'pass'
  }

  if (options.dev && (lower.startsWith('/@') || DEV_PREFIXES.some(prefix => isUnder(lower, prefix)))) {
    return 'pass'
  }

  return 'page'
}

/**
 * The status a page render is refused with while the site is closed
 * (server/plugins/cms-maintenance.ts): reaching the renderer means no file and
 * no server route answers the address. A missing `robots.txt` or
 * `/.well-known/…` file is simply not there — 404, as on any site without it;
 * anything else is the closed site — 503 with the maintenance page.
 */
export function refusedRenderStatus(rawPath: string): 404 | 503 {
  const lower = normalizeRequestPath(rawPath)?.toLowerCase()
  return lower === '/robots.txt' || (lower !== undefined && isUnder(lower, '/.well-known')) ? 404 : 503
}

