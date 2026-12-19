import {
  endRecoverySession,
  recoveryResult,
  requestPasswordReset,
  sessionIdentity,
  setNewPassword,
  type NewPasswordResult,
  type PasswordFailure,
  type RecoveryRequestResult,
  type RecoveryState,
  type SessionIdentity,
} from '../data/supabase-auth'

export type { NewPasswordResult, PasswordFailure, RecoveryRequestResult, RecoveryState, SessionIdentity }

/**
 * An open recovery form says it is in use, so that a login opened in another
 * tab does not cut a form that is being filled in (023, X-1). A recovery
 * session counts as abandoned — and is ended elsewhere — only when no form
 * holds it:
 *
 * - a Web Lock named after the session, held while the form is shown. The
 *   browser keeps it however rarely the tab's timers run (a hidden tab, a
 *   sleeping laptop, C-6) and drops it when the tab closes or crashes;
 * - where Web Locks are missing, a mark in localStorage (the session id and a
 *   time, no secret) renewed every few seconds; a hidden tab may then let it
 *   go stale (a residual risk, docs/implementation/023-account.md).
 *
 * Coordination of the screens only: the database refuses a recovery session
 * every CMS right either way.
 */
const ACTIVE_KEY = 'cms:recovery-form'
const ACTIVE_EVERY_MS = 5_000
const ACTIVE_FOR_MS = 15_000

function lockName(sessionId: string): string {
  return `${ACTIVE_KEY}:${sessionId}`
}

function webLocks(): LockManager | null {
  return typeof navigator !== 'undefined' && navigator.locks ? navigator.locks : null
}

function readActive(): { sessionId: string, at: number } | null {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(ACTIVE_KEY) ?? 'null')
    return value && typeof value === 'object' && 'sessionId' in value && 'at' in value
      ? value as { sessionId: string, at: number }
      : null
  } catch {
    return null
  }
}

function writeActive(sessionId: string | null) {
  try {
    if (sessionId) {
      window.localStorage.setItem(ACTIVE_KEY, JSON.stringify({ sessionId, at: Date.now() }))
    } else {
      window.localStorage.removeItem(ACTIVE_KEY)
    }
  } catch {
    // Storage blocked: the session counts as abandoned elsewhere — the safe side.
  }
}

/** Whether a fresh localStorage mark says a recovery form for this session is open. */
export function recoveryFormActive(sessionId: string | null, now = Date.now()): boolean {
  const mark = readActive()
  return Boolean(sessionId && mark && mark.sessionId === sessionId && now - mark.at < ACTIVE_FOR_MS)
}

/** Whether a recovery form for this session is open in some tab right now: its lock or its mark. */
export async function recoveryFormInUse(sessionId: string | null): Promise<boolean> {
  if (!sessionId) {
    return false
  }

  if (recoveryFormActive(sessionId)) {
    return true
  }

  try {
    const held = (await webLocks()?.query())?.held ?? []
    return held.some(lock => lock.name === lockName(sessionId))
  } catch {
    return false
  }
}

/**
 * Password recovery by email (023, C-138): the scenario of the recovery page
 * and of the login page over the auth adapter. A session made by a recovery
 * link serves only the form it was opened for; anywhere else it is ended —
 * that session alone, checked by its id, so a newer ordinary sign-in is never
 * signed out (X-1, C-1). Browser only.
 */
export function useAdminRecovery() {
  /**
   * Ends a session left from a recovery link, if this browser holds one and no
   * open form uses it. `true`: none is left (or it is in use by a form).
   */
  async function endLeftover(): Promise<boolean> {
    const identity = await sessionIdentity().catch(() => null)

    if (!identity?.recovery || (await recoveryFormInUse(identity.sessionId))) {
      return true
    }

    return endRecoverySession(identity)
  }

  /** Marks the form of this session as in use until the returned stop is called. */
  function holdForm(identity: SessionIdentity): () => void {
    let releaseLock: (() => void) | null = null
    const locks = identity.sessionId ? webLocks() : null

    if (locks && identity.sessionId) {
      void locks.request(lockName(identity.sessionId), () => new Promise<void>((resolve) => {
        releaseLock = resolve
      })).catch(() => undefined)
    }

    writeActive(identity.sessionId)
    const timer = setInterval(() => writeActive(identity.sessionId), ACTIVE_EVERY_MS)

    return () => {
      clearInterval(timer)
      releaseLock?.()
      if (readActive()?.sessionId === identity.sessionId) {
        writeActive(null)
      }
    }
  }

  /** Whether this browser's session is still the recovery session a form was opened for (back from the back/forward cache). */
  async function stillCurrent(identity: SessionIdentity): Promise<boolean> {
    const now = await sessionIdentity().catch(() => null)
    return Boolean(now?.recovery && now.sessionId === identity.sessionId && now.userId === identity.userId)
  }

  return {
    request: (email: string, redirectTo: string): Promise<RecoveryRequestResult> => requestPasswordReset(email, redirectTo),
    /** What the link of this page load gave: the session it made, or why not. */
    result: (): Promise<RecoveryState> => recoveryResult(),
    /** Sets the new password on the checked session, then signs out. */
    setPassword: (identity: SessionIdentity, next: string): Promise<NewPasswordResult> => setNewPassword(identity, next),
    endLeftover,
    holdForm,
    stillCurrent,
  }
}
