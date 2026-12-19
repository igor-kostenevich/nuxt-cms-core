/**
 * Single source for roles, permissions and statuses: the types derive from
 * these lists, so a value added to a type is also in the list that the
 * repository and tests/permissions-sync.test.ts check against.
 */
export const CMS_ROLES = ['owner', 'admin', 'editor'] as const
export const CMS_PERMISSIONS = [
  'settings.update',
  'users.manage',
  'languages.manage',
  'pages.edit',
  'pages.publish',
  'pages.unlock',
  'media.upload',
  'media.edit',
  'media.delete',
  'forms.view',
  'forms.manage',
  'activity.view',
  'analytics.view',
  'analytics.manage',
] as const
/** `pending`: accepted an invitation, waits for the owner — no privileges (015, C-133). */
export const CMS_USER_STATUSES = ['pending', 'active', 'disabled'] as const

export type CmsRole = (typeof CMS_ROLES)[number]
export type CmsPermission = (typeof CMS_PERMISSIONS)[number]
export type CmsUserStatus = (typeof CMS_USER_STATUSES)[number]

/** Identity from the auth provider. Not CMS access. */
export interface CmsAuthIdentity {
  id: string
  email: string
}

/** Row in `cms_users`. Presence here is what grants CMS access. */
export interface CmsMembership {
  userId: string
  role: CmsRole
  status: CmsUserStatus
  /** The name the person gave (015) or set on «My account» (023); null for older members. */
  displayName: string | null
}

/** Active CMS user shown to the UI. Disabled and missing rows never become one. */
export interface CmsUser {
  id: string
  email: string
  role: CmsRole
  status: 'active'
  /** Shown to other CMS users; null until the person gives one (023). The UI falls back to the email. */
  displayName: string | null
}

/**
 * `rate_limited`: too many attempts (the auth server's limit). `email_not_confirmed`:
 * the site asks to confirm the email first (only with `auth.siteAccounts`, 023).
 */
export type CmsLoginResult =
  | { ok: true }
  | { ok: false, reason: 'invalid_credentials' | 'no_cms_access' | 'rate_limited' | 'email_not_confirmed' }
