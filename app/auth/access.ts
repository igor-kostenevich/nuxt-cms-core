import type { CmsAuthIdentity, CmsLoginResult, CmsMembership, CmsUser } from '../types/auth'
import { roleCan } from './permissions'
import { safeRedirect } from './redirect'
import { isAccessPath, isEditPath } from './paths'

/** The key the session snapshot is cached under (useCmsAuth); the admin reads and refreshes it by this key. */
export const CMS_SESSION_KEY = 'cms:auth-session'

export interface CmsAuthSnapshot {
  authenticated: boolean
  user: CmsUser | null
}

const EMPTY_SESSION: CmsAuthSnapshot = {
  authenticated: false,
  user: null,
}

/**
 * Identity without an active cms_users row is still signed in.
 * Only an active row becomes a CmsUser.
 */
export function sessionFromAccess(
  identity: CmsAuthIdentity | null,
  membership: CmsMembership | null,
): CmsAuthSnapshot {
  if (!identity) {
    return EMPTY_SESSION
  }

  if (!membership || membership.status !== 'active') {
    return {
      authenticated: true,
      user: null,
    }
  }

  return {
    authenticated: true,
    user: {
      id: identity.id,
      email: identity.email,
      role: membership.role,
      status: 'active',
      displayName: membership.displayName,
    },
  }
}

/**
 * Password was already accepted. Membership decides whether the CMS session stays.
 * A waiting (pending) or suspended member keeps the session: the access screen
 * tells them their state (015). Without a membership the CMS form signs out.
 */
export function loginAccess(membership: CmsMembership | null): CmsLoginResult {
  if (!membership) {
    return { ok: false, reason: 'no_cms_access' }
  }

  return { ok: true }
}

export type CmsAuthGate =
  | { action: 'allow' }
  | { action: 'login', redirect: string }
  | { action: 'home' }
  | { action: 'access' }

/**
 * Where an /admin request goes.
 * A signed-in person without active CMS access (waiting, suspended, or a site
 * user without a membership) gets the access screen: it says why and what to
 * do, never a login loop or a bare 403 (015). They are not signed out.
 */
export function cmsAuthGate(
  path: string,
  fullPath: string,
  snapshot: CmsAuthSnapshot,
): CmsAuthGate {
  if (!snapshot.authenticated) {
    return {
      action: 'login',
      redirect: safeRedirect(fullPath),
    }
  }

  if (!snapshot.user) {
    return isAccessPath(path) ? { action: 'allow' } : { action: 'access' }
  }

  if (isEditPath(path) && !roleCan(snapshot.user.role, 'pages.edit')) {
    return { action: 'home' }
  }

  return { action: 'allow' }
}
