/**
 * CMS route prefixes. A path is "under" a prefix only on a segment boundary:
 * `/admin/settings` is under `/admin`, `/administer` is not. Case does not
 * matter, as in vue-router's default matching: `/ADMIN/settings` opens the
 * same page as `/admin/settings`.
 */
export const ADMIN_PATH = '/admin'
export const EDIT_PATH = '/admin/edit'
export const LOGIN_PATH = '/admin/login'
/** Where a signed-in person without active CMS access learns why and what to do (015). */
export const ACCESS_PATH = '/admin/access'
/** Accepting an invitation: public, the token is in the fragment (015). */
export const INVITE_PATH = '/admin/invite'
/** Setting a new password from a recovery email: public (023, C-138). */
export const RECOVERY_PATH = '/admin/recovery'
/** The signed-in person's own account: name and password (023, C-137). */
export const ACCOUNT_PATH = '/admin/account'

export function isPathUnder(path: string, prefix: string): boolean {
  const lower = path.toLowerCase()
  return lower === prefix || lower.startsWith(`${prefix}/`)
}

export function isAdminPath(path: string): boolean {
  return isPathUnder(path, ADMIN_PATH)
}

export function isEditPath(path: string): boolean {
  return isPathUnder(path, EDIT_PATH)
}

export function isLoginPath(path: string): boolean {
  return isPathUnder(path, LOGIN_PATH)
}

export function isAccessPath(path: string): boolean {
  return isPathUnder(path, ACCESS_PATH)
}

export function isInvitePath(path: string): boolean {
  return isPathUnder(path, INVITE_PATH)
}

export function isRecoveryPath(path: string): boolean {
  return isPathUnder(path, RECOVERY_PATH)
}
