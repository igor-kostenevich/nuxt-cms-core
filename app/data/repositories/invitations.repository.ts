import type { CmsAuthIdentity } from '../../types/auth'
import {
  CMS_INVITATION_FAILURES,
  type CmsInvitationAcceptStatus,
  type CmsInvitationFailure,
  type CmsInvitationInfo,
} from '../../types/users'
import { getAuthUser, signInWithPassword, signOut } from '../supabase-auth'

/**
 * Invitation acceptance (015) through the Core server routes: the person has
 * no CMS rights yet, so the database is reached by the server (service role),
 * which checks the token itself. The token goes only in the POST body.
 *
 * Its own error rather than CmsDataError: the reasons are the routes' HTTP
 * status messages (one list with the server, `CMS_INVITATION_FAILURES`), not
 * database codes.
 */
export class CmsInvitationError extends Error {
  constructor(readonly reason: CmsInvitationFailure) {
    super(`Invitation: ${reason}`)
    this.name = 'CmsInvitationError'
  }
}

const KNOWN: ReadonlySet<string> = new Set(CMS_INVITATION_FAILURES)

/** The reason the server gave (status message), or `unavailable` for anything else. */
export function invitationFailure(error: unknown): CmsInvitationFailure {
  const message = error != null && typeof error === 'object'
    ? ((error as { statusMessage?: unknown }).statusMessage ?? (error as { data?: { statusMessage?: unknown } }).data?.statusMessage)
    : undefined

  return typeof message === 'string' && KNOWN.has(message) ? message as CmsInvitationFailure : 'unavailable'
}

export function createInvitationsRepository() {
  async function inspect(token: string): Promise<CmsInvitationInfo> {
    try {
      return await $fetch<CmsInvitationInfo>('/api/cms/invitations/inspect', { method: 'POST', body: { token } })
    } catch (error) {
      throw new CmsInvitationError(invitationFailure(error))
    }
  }

  async function accept(
    token: string,
    name: string,
    password?: string,
  ): Promise<{ status: CmsInvitationAcceptStatus, email: string }> {
    try {
      return await $fetch('/api/cms/invitations/accept', { method: 'POST', body: { token, name, password } })
    } catch (error) {
      throw new CmsInvitationError(invitationFailure(error))
    }
  }

  /** The account signed in in this browser, if any: an invitation is accepted with it only if the email matches. */
  function account(): Promise<CmsAuthIdentity | null> {
    return getAuthUser()
  }

  /** Sign in with an existing account's own password (never set by the CMS). */
  async function signIn(email: string, password: string): Promise<boolean> {
    return (await signInWithPassword(email, password)).ok
  }

  return { inspect, accept, account, signIn, signOut: () => signOut() }
}
