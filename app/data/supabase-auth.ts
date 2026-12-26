import {
  appendResponseHeader,
  getRequestProtocol,
  parseCookies,
  setCookie,
  type H3Event,
} from 'h3'
import { createBrowserClient, createServerClient, type CookieOptions } from '@supabase/ssr'
import {
  createClient,
  isAuthApiError,
  isAuthSessionMissingError,
  type Session,
  type SupabaseClient,
} from '@supabase/supabase-js'
import type { CmsAuthIdentity } from '../types/auth'
import type { Database } from './database.types'
import { CmsDataError } from './errors'
import { isRecoveryToken, tokenClaims, tokenFitsTab } from './session-guard'
import { isStorageJwtRefusal, readSupabasePublicConfig } from './supabase'

/**
 * Session-aware Supabase access. Public reads must keep using `supabase.ts`.
 *
 * The browser client is a singleton. The server client is cached on the
 * request event, never in module scope: a module-level server client would
 * reuse one user's cookies for the next request.
 */

const AUTH_CLIENT_KEY = 'cmsSupabaseAuthClient'

let browserClient: SupabaseClient<Database> | undefined

type AuthEventContext = {
  [AUTH_CLIENT_KEY]?: SupabaseClient<Database>
}

export function getSupabaseAuthClient(request?: H3Event): SupabaseClient<Database> {
  // The browser client is created once, while a component or middleware still
  // has the Nuxt instance. Later calls reuse it and do not touch composables.
  if (import.meta.client) {
    if (!browserClient) {
      const { url, key } = readSupabasePublicConfig()
      // The SDK's own options otherwise (023, C-138): PKCE and the code
      // exchange on load serve the recovery link, and @supabase/ssr shares
      // this one client with the site on the page.
      browserClient = createBrowserClient<Database>(url, key, {
        // @supabase/ssr does not set Secure by default. Following the protocol
        // keeps http://localhost working and HTTPS sites protected.
        cookieOptions: { secure: window.location.protocol === 'https:' },
        global: { fetch: watchTokenRefusals(globalThis.fetch.bind(globalThis)) },
      })
    }

    return browserClient
  }

  if (!request) {
    throw new CmsDataError(
      'unknown',
      'CMS auth is only available during a request.',
    )
  }

  const context = request.context as AuthEventContext
  const existing = context[AUTH_CLIENT_KEY]

  if (existing) {
    return existing
  }

  // First call for this request must happen inside Nuxt setup or middleware.
  // After an await the Nuxt instance is gone, so later calls only read the
  // client cached on the event above.
  const { url, key } = readSupabasePublicConfig()
  const client = createServerClient<Database>(url, key, {
    // Honours X-Forwarded-Proto, so a TLS-terminating proxy still yields Secure.
    cookieOptions: { secure: getRequestProtocol(request) === 'https' },
    cookies: {
      getAll() {
        return Object.entries(parseCookies(request)).map(([name, value]) => ({ name, value }))
      },
      setAll(cookies, headers) {
        writeAuthCookies(request, cookies, headers)
      },
    },
  })

  context[AUTH_CLIENT_KEY] = client
  return client
}

/**
 * Drops the session client cached on this request (025). Nitro's route cache
 * renders with the visitor's cookies stripped but shares `event.context`: a
 * client left there by the maintenance gate would render a member's session
 * into a page the cache then serves to everyone. Cookies it already wrote stay
 * on the response.
 */
export function forgetSupabaseAuthClient(request: H3Event): void {
  (request.context as AuthEventContext)[AUTH_CLIENT_KEY] = undefined
}

function writeAuthCookies(
  event: H3Event,
  cookies: { name: string, value: string, options: CookieOptions }[],
  headers: Record<string, string>,
) {
  for (const cookie of cookies) {
    setCookie(event, cookie.name, cookie.value, cookie.options)
  }

  for (const [name, value] of Object.entries(headers)) {
    appendResponseHeader(event, name as 'cache-control', value)
  }
}

export async function getAuthUser(request?: H3Event): Promise<CmsAuthIdentity | null> {
  const client = getSupabaseAuthClient(request)
  const { data, error } = await client.auth.getUser()

  if (error) {
    const kind = classifySessionError(error)

    if (kind === 'missing') {
      return null
    }

    if (kind === 'stale') {
      // The cookie holds a session the auth server rejects. Drop it locally,
      // otherwise every request would fail on the same cookie. Best effort:
      // the visitor is anonymous either way.
      await client.auth.signOut({ scope: 'local' }).catch(() => undefined)
      return null
    }

    throw new CmsDataError('unknown', `Failed to read the CMS session: ${error.message}`, {
      cause: error,
    })
  }

  if (!data.user) {
    return null
  }

  // A session made by a password recovery link exists to set a new password,
  // not to work in the CMS (023, X-1): the CMS treats it as signed out, and the
  // database grants it no privilege either (cms_recovery_session). The token
  // read here is the one getUser has just validated.
  const { data: stored } = await client.auth.getSession()

  if (stored.session && isRecoveryToken(tokenClaims(stored.session.access_token))) {
    return null
  }

  return {
    id: data.user.id,
    email: data.user.email ?? '',
  }
}

export type SignInFailure = 'invalid_credentials' | 'rate_limited' | 'email_not_confirmed'

export async function signInWithPassword(
  email: string,
  password: string,
  request?: H3Event,
): Promise<{ ok: true, identity: CmsAuthIdentity } | { ok: false, reason: SignInFailure }> {
  const { data, error } = await getSupabaseAuthClient(request).auth.signInWithPassword({
    email,
    password,
  })

  if (error) {
    const reason = signInFailure(error)

    if (reason) {
      return { ok: false, reason }
    }

    throw new CmsDataError('unknown', `Failed to sign in: ${error.message}`, {
      cause: error,
    })
  }

  if (!data.user) {
    return { ok: false, reason: 'invalid_credentials' }
  }

  return {
    ok: true,
    identity: {
      id: data.user.id,
      email: data.user.email ?? email,
    },
  }
}

export async function signOut(request?: H3Event): Promise<void> {
  const { error } = await getSupabaseAuthClient(request).auth.signOut({ scope: 'local' })

  if (error && classifySessionError(error) === 'failure') {
    throw new CmsDataError('unknown', `Failed to sign out: ${error.message}`, {
      cause: error,
    })
  }
}

/** Who the browser session belongs to, read from storage (no request). */
export interface SessionIdentity {
  userId: string
  email: string
  /** The `session_id` claim: one sign-in. A new sign-in, even of the same user, has another. */
  sessionId: string | null
  /** The session was made by a password recovery link (AMR `recovery`, 023). */
  recovery: boolean
}

/**
 * Calls `callback` on every auth event of the browser session — here or in
 * another tab of the same site (supabase-js relays them) — with who the
 * session now belongs to, or null. What the event means is left to the caller:
 * it compares identities, not event names (023). Browser only; returns the
 * unsubscribe function.
 */
export function onAuthChange(callback: (identity: SessionIdentity | null, initial: boolean) => void): () => void {
  const { data } = getSupabaseAuthClient().auth.onAuthStateChange((event, session) => {
    // `initial`: the state when the listener subscribes. Its null may only mean
    // the session could not be read (offline with an expired token, 023 R-C-4).
    callback(identityOf(session), event === 'INITIAL_SESSION')
  })

  return () => data.subscription.unsubscribe()
}

/** The identity of the stored session, without a request. Browser only. */
export async function sessionIdentity(): Promise<SessionIdentity | null> {
  const { data } = await getSupabaseAuthClient().auth.getSession()
  return identityOf(data.session)
}

function identityOf(session: Session | null): SessionIdentity | null {
  if (!session?.user) {
    return null
  }

  const claims = tokenClaims(session.access_token)

  return {
    userId: session.user.id,
    email: session.user.email ?? '',
    sessionId: typeof claims?.session_id === 'string' ? claims.session_id : null,
    recovery: isRecoveryToken(claims),
  }
}

export type SessionCheck = 'alive' | 'ended' | 'failure'

let sessionCheck: Promise<SessionCheck> | null = null

/**
 * Asks the auth server whether the session of this tab is still valid —
 * after the backend refused its token (`auth_rejected`). One request per tab:
 * calls while one runs share it. A session the server rejects is dropped
 * locally, which signs the tab out (SIGNED_OUT reaches the session
 * coordinator); a network failure changes nothing. If another sign-in replaced
 * the session meanwhile, the answer is about the old one and is dropped (023).
 * Browser only.
 */
export function confirmSession(): Promise<SessionCheck> {
  sessionCheck ??= runSessionCheck().finally(() => {
    sessionCheck = null
  })
  return sessionCheck
}

async function runSessionCheck(): Promise<SessionCheck> {
  const auth = getSupabaseAuthClient().auth
  const { data: read, error: readError } = await auth.getSession()

  // An expired token whose refresh failed on the network: unknown, not ended.
  if (readError) {
    return 'failure'
  }

  const before = read.session

  if (!before) {
    return 'ended'
  }

  const { error } = await auth.getUser()

  if (!error) {
    return 'alive'
  }

  const kind = classifySessionError(error)

  if (kind === 'failure') {
    return 'failure'
  }

  const now = (await auth.getSession()).data.session

  if (now && now.access_token !== before.access_token) {
    // A new sign-in or refresh replaced the checked session: not ours to end.
    return 'alive'
  }

  if (now) {
    await auth.signOut({ scope: 'local' }).catch(() => undefined)
  }

  return 'ended'
}

/**
 * Wraps the session client's fetch: when the backend refuses the token itself
 * (PostgREST PGRST301 / PGRST303, a JWT refusal of Storage), the session is
 * checked once (`confirmSession`). The response goes back unchanged; nothing
 * is repeated.
 */
function watchTokenRefusals(base: typeof fetch): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const refused = refuseForeignToken(url, input, init)

    if (refused) {
      return refused
    }

    const response = await base(input, init)

    if (response.status === 401 && url.includes('/rest/v1/')) {
      void confirmSession()
    } else if ((response.status === 400 || response.status === 403) && url.includes('/storage/v1/')) {
      void response.clone().text().then((body) => {
        if (isStorageJwtRefusal(body)) {
          void confirmSession()
        }
      }, () => undefined)
    }

    return response
  }
}

/**
 * A data request (or a password change) of an admin tab that would leave with
 * another account's token, or a recovery session's, is answered here and never
 * sent (023, X-5; session-guard.ts). The answer reads as a refused token, so
 * the data layer reports `auth_rejected`; the session coordinator handles the
 * tab when the auth event arrives.
 */
export function refuseForeignToken(url: string, input: RequestInfo | URL, init?: RequestInit): Response | null {
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
  const data = url.includes('/rest/v1/') || url.includes('/storage/v1/')
  const ownAccount = url.includes('/auth/v1/user') && method === 'PUT'

  if (!data && !ownAccount) {
    return null
  }

  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
  const token = headers.get('Authorization')?.replace(/^Bearer\s+/i, '') ?? null

  if (tokenFitsTab(token)) {
    return null
  }

  const json = (status: number, body: object) => new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

  if (url.includes('/storage/v1/')) {
    return json(400, { statusCode: '403', error: 'Unauthorized', message: 'invalid jwt: the session of this tab changed' })
  }

  if (ownAccount) {
    return json(403, { code: 'cms_session_changed', msg: 'The session of this tab changed' })
  }

  return json(401, { code: 'CMSSW', message: 'The session of this tab changed', details: null, hint: null })
}

function signInFailure(error: { code?: string, name?: string, status?: number }): SignInFailure | null {
  if (error.code === 'invalid_credentials' || error.name === 'AuthInvalidCredentialsError') {
    return 'invalid_credentials'
  }

  if (error.status === 429 || error.code === 'over_request_rate_limit') {
    return 'rate_limited'
  }

  if (error.code === 'email_not_confirmed') {
    return 'email_not_confirmed'
  }

  return null
}

// ── Own password (023, C-137) ─────────────────────────────────────────────

export type PasswordFailure =
  | 'wrong_current'
  | 'same_password'
  | 'weak_password'
  | 'reauthentication_needed'
  | 'rate_limited'
  /** The session in this browser belongs to another account than the form was opened for. */
  | 'account_changed'
  | 'failure'

export type PasswordResult = { ok: true } | { ok: false, reason: PasswordFailure }

/**
 * Why the auth server refused a new password (codes of GoTrue v2.195, 023 S-1).
 * Anything unknown is `failure`: the form says «try again», never the server text.
 */
export function passwordFailure(error: unknown): PasswordFailure {
  const { code, status, name } = (typeof error === 'object' && error !== null ? error : {}) as {
    code?: string
    status?: number
    name?: string
  }

  switch (code) {
    case 'current_password_invalid':
    case 'current_password_required':
    case 'invalid_credentials':
      return 'wrong_current'
    case 'same_password':
      return 'same_password'
    case 'weak_password':
      return 'weak_password'
    case 'reauthentication_needed':
    case 'reauthentication_not_valid':
      return 'reauthentication_needed'
    case 'over_request_rate_limit':
    case 'over_email_send_rate_limit':
      return 'rate_limited'
    case 'cms_session_changed':
      return 'account_changed'
  }

  if (name === 'AuthWeakPasswordError') {
    return 'weak_password'
  }

  if (name === 'AuthInvalidCredentialsError') {
    return 'wrong_current'
  }

  return status === 429 ? 'rate_limited' : 'failure'
}

/**
 * Changes the password of the signed-in person (023, C-137). Deterministic,
 * whatever the project's Auth settings:
 * 1. The current password is checked by signing in with a separate client
 *    that keeps nothing (no storage, no refresh, no events in the tabs); its
 *    user must be the expected one; its session is closed right after.
 * 2. The new password is set on the session with `current_password`: with
 *    «Require current password» on, the server checks it again — the real
 *    boundary; without it the parameter is ignored and only step 1 checks.
 * Browser only. Never uses the secret key.
 */
export async function changePassword(
  expectedUserId: string,
  email: string,
  current: string,
  next: string,
): Promise<PasswordResult> {
  const auth = getSupabaseAuthClient().auth

  if ((await sessionIdentity())?.userId !== expectedUserId) {
    return { ok: false, reason: 'account_changed' }
  }

  const check = await verifyPassword(expectedUserId, email, current)

  if (check !== true) {
    return { ok: false, reason: check }
  }

  // The session may have changed while the check ran (a sign-in in another tab).
  if ((await sessionIdentity())?.userId !== expectedUserId) {
    return { ok: false, reason: 'account_changed' }
  }

  try {
    const { error } = await auth.updateUser({ password: next, current_password: current })
    return error ? { ok: false, reason: passwordFailure(error) } : { ok: true }
  } catch (error) {
    return { ok: false, reason: passwordFailure(error) }
  }
}

async function verifyPassword(expectedUserId: string, email: string, password: string): Promise<true | PasswordFailure> {
  const { url, key } = readSupabasePublicConfig()
  const probe = createClient<Database>(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      // Its own key: a shared one would make GoTrue clients treat it as the
      // same session as the CMS session (see supabase.ts).
      storageKey: 'cms-password-check',
    },
  })

  try {
    const { data, error } = await probe.auth.signInWithPassword({ email, password })

    if (error) {
      return passwordFailure(error)
    }

    return data.user?.id === expectedUserId ? true : 'account_changed'
  } catch (error) {
    return passwordFailure(error)
  } finally {
    // Local scope only: «global» would also end the CMS session. Ends the
    // probe's own session on the server too.
    await probe.auth.signOut({ scope: 'local' }).catch(() => undefined)
  }
}

// ── Password recovery (023, C-138) ────────────────────────────────────────

export type RecoveryRequestResult =
  | { ok: true }
  | { ok: false, reason: 'rate_limited' | 'send_failed' | 'failure' }

/**
 * Asks the auth server to email a recovery link (PKCE: the code verifier stays
 * in this browser's cookie). For an unknown email the server answers as for a
 * known one and sends nothing. Browser only.
 */
export async function requestPasswordReset(email: string, redirectTo: string): Promise<RecoveryRequestResult> {
  try {
    const { error } = await getSupabaseAuthClient().auth.resetPasswordForEmail(email, { redirectTo })

    if (!error) {
      return { ok: true }
    }

    if (error.status === 429 || error.code === 'over_email_send_rate_limit' || error.code === 'over_request_rate_limit') {
      return { ok: false, reason: 'rate_limited' }
    }

    return { ok: false, reason: (error.status ?? 0) >= 500 ? 'send_failed' : 'failure' }
  } catch {
    return { ok: false, reason: 'failure' }
  }
}

/**
 * `exchange_failed`: the server refused the code (used, expired, invalid).
 * `no_session`: nothing was exchanged — the code verifier is not in this
 * browser (the link was opened in another one) — or the session is not one
 * from a recovery link.
 */
export type RecoveryState =
  | { ok: true, identity: SessionIdentity }
  | { ok: false, reason: 'exchange_failed' | 'no_session' | 'failure' }

/**
 * What the recovery link gave this page. The SDK exchanges the code itself
 * while it initialises (the browser client is created by this call at the
 * latest); this reads the outcome. Only a live session made by a recovery
 * link counts — a code in the address or any other session is not enough.
 * Browser only.
 */
export async function recoveryResult(): Promise<RecoveryState> {
  const auth = getSupabaseAuthClient().auth
  const { error } = await auth.initialize()

  if (error) {
    return { ok: false, reason: 'exchange_failed' }
  }

  const identity = await sessionIdentity()

  if (!identity?.recovery) {
    return { ok: false, reason: 'no_session' }
  }

  const { error: userError } = await auth.getUser()

  if (userError) {
    return { ok: false, reason: classifySessionError(userError) === 'failure' ? 'failure' : 'exchange_failed' }
  }

  return { ok: true, identity }
}

export type NewPasswordResult =
  | { ok: true, signedOut: boolean }
  | { ok: false, reason: PasswordFailure }

/**
 * Signs out a session left from a recovery link — abandoned, or kept after a
 * failed sign-out (023, X-1) — but only the one that was checked: if another
 * sign-in replaced it meanwhile, nothing is signed out. Local scope ends that
 * session on the server too. Browser only; `true` when none is left.
 */
export async function endRecoverySession(expected: SessionIdentity): Promise<boolean> {
  const now = await sessionIdentity()

  if (!now?.recovery || now.sessionId !== expected.sessionId || now.userId !== expected.userId) {
    return !now?.recovery
  }

  const { error } = await getSupabaseAuthClient().auth.signOut({ scope: 'local' })
    .catch((cause: unknown) => ({ error: cause }))
  return !error
}

/**
 * Sets the new password on the recovery session the form was opened for (the
 * same user and the same sign-in), then signs this browser out: the recovery
 * session could change the password again without the old one (023 S-1в).
 * `signedOut: false` — the password is changed, the sign-out failed; the login
 * page tries it again. Browser only.
 */
export async function setNewPassword(expected: SessionIdentity, next: string): Promise<NewPasswordResult> {
  const auth = getSupabaseAuthClient().auth
  const now = await sessionIdentity()

  if (!now?.recovery || now.userId !== expected.userId || now.sessionId !== expected.sessionId) {
    return { ok: false, reason: 'account_changed' }
  }

  try {
    const { error } = await auth.updateUser({ password: next })

    if (error) {
      return { ok: false, reason: passwordFailure(error) }
    }
  } catch (error) {
    return { ok: false, reason: passwordFailure(error) }
  }

  const { error } = await auth.signOut({ scope: 'local' }).catch((cause: unknown) => ({ error: cause }))
  return { ok: true, signedOut: !error }
}

export type SessionErrorKind = 'missing' | 'stale' | 'failure'

/**
 * How a session read failed:
 * - `missing`: there is no session.
 * - `stale`: the cookie holds a session the auth server rejects (expired or
 *   reused refresh token, deleted user, bad JWT). Treated as signed out.
 * - `failure`: network or server trouble. The session state is unknown.
 */
export function classifySessionError(error: unknown): SessionErrorKind {
  if (isAuthSessionMissingError(error)) {
    return 'missing'
  }

  if (isAuthApiError(error) && error.status >= 400 && error.status < 500 && error.status !== 429) {
    return 'stale'
  }

  return 'failure'
}
