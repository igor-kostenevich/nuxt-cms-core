/**
 * Open tabs of the public site while it is closed (025, C-140): what the
 * client branch of `cms-maintenance.global.ts` does with a navigation. Kept
 * apart from Nuxt for tests.
 */

/** How often a tab of the site may ask whether the site was closed, at most. */
export const MAINTENANCE_NAVIGATION_CHECK_MS = 15_000

/** A navigation waits for the check at most this long; no answer counts as open (as on the server, flag.ts). */
export const MAINTENANCE_NAVIGATION_TIMEOUT_MS = 1_500

export interface MaintenanceNavigation {
  to: { path: string, fullPath: string, hash: string }
  from: { path: string, fullPath: string, hash: string } | null
  hydrating: boolean
  /** The server let an active member through a closed site (the state of this page's request). */
  member: boolean
  /**
   * The path of the prerendered file this tab opened, if it did: such a file is
   * served past the gate, so reloading that path would bring the same file back.
   */
  prerenderedPath?: string | null
}

/**
 * What a navigation does while the site may be closed:
 * - `none`: hydration, the admin, a change of the hash only — and, for a
 *   member, a change of the query only (search, paging, filters of the site
 *   stay in the page; the server checked the member when the page loaded);
 * - `reload`: a member changes the path: a full page load, so the server
 *   answers it;
 * - `check`: a visitor's tab changes the path or the query: it asks whether
 *   the site was closed (at most every 15 s) and reloads if so.
 */
export type MaintenanceNavigationAction = 'none' | 'reload' | 'check'

export function maintenanceNavigationAction({ to, from, hydrating, member, prerenderedPath }: MaintenanceNavigation): MaintenanceNavigationAction {
  // `/admin` in lower case only, as the server gate (server/cms/maintenance/classify.ts).
  if (hydrating || to.path === prerenderedPath || to.path === '/admin' || to.path.startsWith('/admin/')) {
    return 'none'
  }

  if (from && stripHash(to.fullPath, to.hash) === stripHash(from.fullPath, from.hash)) {
    return 'none'
  }

  if (member) {
    return from && to.path === from.path ? 'none' : 'reload'
  }

  return 'check'
}

function stripHash(fullPath: string, hash: string): string {
  return hash && fullPath.endsWith(hash) ? fullPath.slice(0, -hash.length) : fullPath
}

/**
 * The flag as a tab reads it: anonymously, at most once per interval; a
 * failed read keeps the site as it is (no reload) and is tried again at the
 * next navigation after the interval.
 */
export function createNavigationFlagCheck(read: () => Promise<boolean>, now: () => number = Date.now, intervalMs = MAINTENANCE_NAVIGATION_CHECK_MS) {
  let checkedAt = -Infinity
  let last = false

  return async function check(): Promise<boolean> {
    const at = now()

    if (at - checkedAt < intervalMs) {
      return last
    }

    checkedAt = at

    try {
      last = await read()
    } catch {
      last = false
    }

    return last
  }
}

/**
 * The address of the full page load, on this site only: a path such as
 * `//host/x` would otherwise leave for another host. Null when it would.
 * `href` is the router's (it carries `app.baseURL`).
 */
export function sameOriginReload(href: string, origin: string): string | null {
  try {
    const url = new URL(href, origin)
    return url.origin === origin ? url.href : null
  } catch {
    return null
  }
}

