import type { CmsRole, CmsUserStatus } from './auth'

/**
 * The team screen (015, MASTER_PLAN C-133): members and open invitations in
 * one list. Only the owner reads it (`users.manage`).
 */
export type CmsTeamStatus = CmsUserStatus | 'invited' | 'expired'

export interface CmsTeamRow {
  kind: 'member' | 'invitation'
  /** User id of a member, invitation id of an invitation. */
  id: string
  email: string
  /** The name the person gave when accepting; null for invitations and older members. */
  displayName: string | null
  role: CmsRole
  status: CmsTeamStatus
  isSelf: boolean
  /** Invitations only: when the link stops working. */
  expiresAt: string | null
  createdAt: string
  lastSignInAt: string | null
}

/** A new invitation link. The token is shown once and never stored in clear. */
export interface CmsInvitationLink {
  id: string
  token: string
  expiresAt: string
}

/** Outcome of opening access with the code the person read out. */
export type CmsApproveResult = 'approved' | 'invalid_code' | 'code_changed'

/** The caller's own membership; the code only while it waits for the owner. */
export interface CmsMyAccess {
  status: CmsUserStatus
  role: CmsRole
  displayName: string | null
  approvalCode: string | null
}

/** What the invitation page shows before accepting (from the server route). */
export interface CmsInvitationInfo {
  email: string
  role: CmsRole
  expiresAt: string
  expired: boolean
  /** An auth account with this email already exists: accept by signing in with it. */
  accountExists: boolean
  /** The site has its own visitor accounts (`auth.siteAccounts`): the CMS creates none. */
  siteAccounts: boolean
}

export type CmsInvitationAcceptStatus = 'pending' | 'already_member'

/**
 * Why the invitation routes refused, as the HTTP status message: one list for
 * the server and the page, so a renamed reason cannot silently become
 * «unavailable» on the page.
 */
export const CMS_INVITATION_FAILURES = [
  /** Used, replaced, cancelled, expired or unknown. */
  'invitation_invalid',
  /** Signed in with another account than the invitation's. */
  'other_account',
  /** An account with this email exists: sign in with it first. */
  'account_exists',
  /** The site has its own visitor accounts: sign up on the site first (C-134). */
  'site_accounts',
  'name_required',
  'weak_password',
  /** The account was created but the outcome is unknown: retry, or sign in with the new password (C-2). */
  'accept_uncertain',
  'unavailable',
] as const

export type CmsInvitationFailure = (typeof CMS_INVITATION_FAILURES)[number]

/** Limits shared by the page, the server and the database (015). */
export const CMS_DISPLAY_NAME_MAX = 80
export const CMS_PASSWORD_MIN = 8
/** bcrypt reads at most 72 bytes. */
export const CMS_PASSWORD_MAX_BYTES = 72
