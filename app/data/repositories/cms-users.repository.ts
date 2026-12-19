import type { H3Event } from 'h3'
import {
  CMS_ROLES,
  CMS_USER_STATUSES,
  type CmsMembership,
  type CmsRole,
  type CmsUserStatus,
} from '../../types/auth'
import { CmsDataError } from '../errors'
import { getSupabaseAuthClient } from '../supabase-auth'
import { toCmsDataError } from '../supabase'

const TABLE = 'cms_users'

/** Database row shape. snake_case stays inside the data layer. */
interface CmsUserRow {
  user_id: string
  role: string
  status: string
  display_name: string | null
}

const ROLES = new Set<string>(CMS_ROLES)
const STATUSES = new Set<string>(CMS_USER_STATUSES)

function toMembership(row: CmsUserRow): CmsMembership {
  if (!isRole(row.role) || !isStatus(row.status)) {
    throw new CmsDataError('unknown', 'CMS user row has an unexpected role or status.')
  }

  return {
    userId: row.user_id,
    role: row.role,
    status: row.status,
    displayName: row.display_name,
  }
}

function isRole(value: string): value is CmsRole {
  return ROLES.has(value)
}

function isStatus(value: string): value is CmsUserStatus {
  return STATUSES.has(value)
}

/** A role from the database, or an error: the one guard for `cms_users` rows (015 reuses it). */
export function toRole(value: string): CmsRole {
  if (!isRole(value)) {
    throw new CmsDataError('unknown', `Unexpected role "${value}".`)
  }
  return value
}

export function toStatus(value: string): CmsUserStatus {
  if (!isStatus(value)) {
    throw new CmsDataError('unknown', `Unexpected membership status "${value}".`)
  }
  return value
}

export function createCmsUsersRepository(request?: H3Event) {
  /**
   * Reads one membership through the session client.
   * RLS only returns the caller's own row, so another user's id comes back null.
   * `request` is the server event captured while Nuxt context still exists.
   */
  async function getByUserId(userId: string): Promise<CmsMembership | null> {
    const { data, error } = await getSupabaseAuthClient(request)
      .from(TABLE)
      .select('user_id, role, status, display_name')
      .eq('user_id', userId)
      .maybeSingle<CmsUserRow>()

    if (error) {
      throw toCmsDataError(error, 'Failed to load CMS user')
    }

    if (!data) {
      return null
    }

    return toMembership(data)
  }

  return { getByUserId }
}
