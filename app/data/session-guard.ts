/**
 * Who the requests of this admin tab must be sent as (023, X-5). The session is
 * shared by the tabs through a cookie: another sign-in in a neighbouring tab
 * changes the token of this tab's next request before its auth event arrives
 * (spike S-5+). So the session client checks the token a request actually
 * carries against the user this tab was opened for, and the request is not
 * sent when they differ. Set only while an admin tab's session coordinator is
 * mounted; public pages never set it, so the requests of the site (which may
 * share the browser client, `auth.siteAccounts`) are never touched.
 *
 * A guard against sending an operation as the wrong account, not a permission
 * check: RLS and the database functions decide what any token may do.
 * No SDK here: the unload release of the public repositories reads it too.
 */

let expected: string | null = null

export function expectSessionUser(userId: string | null) {
  expected = userId
}

export function expectedSessionUser(): string | null {
  return expected
}

/**
 * The payload of an access token, unverified: only to tell sessions apart on
 * this page. Every request is still checked by the server.
 */
export function tokenClaims(token: string): Record<string, unknown> | null {
  try {
    const payload = token.split('.')[1] ?? ''
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    const json = decodeURIComponent(Array.from(atob(base64), char => `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`).join(''))
    const value: unknown = JSON.parse(json)
    return typeof value === 'object' && value !== null ? value as Record<string, unknown> : null
  } catch {
    return null
  }
}

/** The session was made by a password recovery link (AMR `recovery`): not a CMS session (023, X-1). */
export function isRecoveryToken(claims: Record<string, unknown> | null): boolean {
  const amr = Array.isArray(claims?.amr) ? claims.amr : []
  return amr.some(entry => typeof entry === 'object' && entry !== null && (entry as { method?: unknown }).method === 'recovery')
}

/**
 * Whether a token may carry a request of this tab: always when no tab user is
 * expected; otherwise only a token of that user from an ordinary sign-in.
 */
export function tokenFitsTab(token: string | null): boolean {
  if (!expected) {
    return true
  }

  const claims = token ? tokenClaims(token) : null
  return claims?.sub === expected && !isRecoveryToken(claims)
}
