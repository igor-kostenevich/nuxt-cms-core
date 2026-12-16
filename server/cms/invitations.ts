import { createHash } from 'node:crypto'
import {
  CMS_DISPLAY_NAME_MAX,
  CMS_PASSWORD_MAX_BYTES,
  CMS_PASSWORD_MIN,
  type CmsInvitationFailure,
} from '../../app/types/users'

/**
 * Invitation acceptance (015, MASTER_PLAN C-133, C-134). Pure helpers of the
 * server routes `/api/cms/invitations/*`, tested in tests/invitations-server.test.ts.
 *
 * The token travels only in the body of a POST: the link keeps it in the
 * fragment (`/admin/invite#t=…`), so it is never in a URL the server, a proxy
 * or an analytics script sees. It is never logged; the database stores only
 * its sha256.
 */

/** 32 random bytes in base64url, as `cms_invitation_token()` makes them. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/

export function readToken(value: unknown): string | null {
  return typeof value === 'string' && TOKEN.test(value) ? value : null
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/**
 * The name a person gives: trimmed, 1–CMS_DISPLAY_NAME_MAX characters, no control characters — C0, DEL
 * and C1, as the database check `[[:cntrl:]]` refuses them.
 */
export function readName(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }

  const name = value.trim()
  // eslint-disable-next-line no-control-regex
  return name.length >= 1 && name.length <= CMS_DISPLAY_NAME_MAX && !/[\u0000-\u001F\u007F-\u009F]/.test(name) ? name : null
}

/** A new password: at least CMS_PASSWORD_MIN characters, at most 72 bytes (the project may ask for more). */
export function readPassword(value: unknown): string | null {
  return typeof value === 'string' && value.length >= CMS_PASSWORD_MIN && new TextEncoder().encode(value).length <= CMS_PASSWORD_MAX_BYTES
    ? value
    : null
}

export interface InvitationFacts {
  email: string
  expired: boolean
  accountExists: boolean
}

export type AcceptPath =
  | { kind: 'existing', userId: string }
  | { kind: 'new' }
  | { kind: 'refuse', reason: AcceptRefusal }

export type AcceptRefusal = Extract<CmsInvitationFailure, 'other_account' | 'account_exists' | 'site_accounts' | 'invitation_invalid'>

/**
 * Which way an acceptance goes. A signed-in person accepts with their own
 * account (only if it is the invitation's email). Without a session the CMS
 * creates an account only when none exists and the Auth serves only the CMS.
 */
export function acceptPath(
  invitation: InvitationFacts | null,
  session: { id: string, email: string } | null,
  siteAccounts: boolean,
): AcceptPath {
  if (!invitation || invitation.expired) {
    return { kind: 'refuse', reason: 'invitation_invalid' }
  }

  if (session) {
    return session.email.toLowerCase() === invitation.email
      ? { kind: 'existing', userId: session.id }
      : { kind: 'refuse', reason: 'other_account' }
  }

  if (invitation.accountExists) {
    return { kind: 'refuse', reason: 'account_exists' }
  }

  if (siteAccounts) {
    return { kind: 'refuse', reason: 'site_accounts' }
  }

  return { kind: 'new' }
}

/** HTTP status of a refusal; the reason is the status message the page translates. */
export const REFUSAL_STATUS: Record<AcceptRefusal, number> = {
  other_account: 409,
  account_exists: 409,
  site_accounts: 409,
  invitation_invalid: 410,
}

/**
 * After the database refused to finalize, what to do with an account this
 * request created (C-2). A transport error is not a rollback: the membership
 * may have been committed. So the account is deleted only when the database
 * refused explicitly (the invitation is no longer valid, the name was wrong)
 * AND the membership check says for sure there is none. Anything uncertain
 * keeps the account: the person retries the link or signs in with the password
 * they just chose.
 *
 * `memberStatus`: the membership status, null when there is none, undefined
 * when the check itself failed.
 */
export type FinalizeRecovery =
  | { kind: 'member', status: string }
  | { kind: 'delete', failure: Extract<CmsInvitationFailure, 'invitation_invalid' | 'name_required'> }
  | { kind: 'keep' }

export function finalizeRecovery(errorCode: string | undefined, memberStatus: string | null | undefined): FinalizeRecovery {
  if (typeof memberStatus === 'string') {
    return { kind: 'member', status: memberStatus }
  }

  if (memberStatus === null && (errorCode === 'CMSIN' || errorCode === '22023')) {
    return { kind: 'delete', failure: errorCode === 'CMSIN' ? 'invitation_invalid' : 'name_required' }
  }

  return { kind: 'keep' }
}
