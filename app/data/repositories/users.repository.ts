import type { H3Event } from 'h3'
import { CMS_USER_STATUSES, type CmsRole, type CmsUserStatus } from '../../types/auth'
import type {
  CmsApproveResult,
  CmsInvitationLink,
  CmsMyAccess,
  CmsTeamRow,
  CmsTeamStatus,
} from '../../types/users'
import { CmsDataError } from '../errors'
import { getSupabaseAuthClient } from '../supabase-auth'
import { toCmsDataError } from '../supabase'
import { toRole, toStatus } from './cms-users.repository'

/** Database row shapes. snake_case stays inside the data layer. */
interface TeamRowDb {
  kind: string
  id: string
  email: string
  display_name: string | null
  role: string
  status: string
  is_self: boolean
  expires_at: string | null
  created_at: string
  last_sign_in_at: string | null
}

interface InvitationLinkDb {
  id: string
  token: string
  expires_at: string
}

interface MyAccessDb {
  status: string
  role: string
  display_name: string | null
  approval_code: string | null
}

const TEAM_STATUSES = new Set<string>([...CMS_USER_STATUSES, 'invited', 'expired'])
const APPROVE_RESULTS = new Set<string>(['approved', 'invalid_code', 'code_changed'])

export function toTeamRow(row: TeamRowDb): CmsTeamRow {
  if ((row.kind !== 'member' && row.kind !== 'invitation') || !TEAM_STATUSES.has(row.status)) {
    throw new CmsDataError('unknown', 'Team row has an unexpected kind or status.')
  }

  return {
    kind: row.kind,
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: toRole(row.role),
    status: row.status as CmsTeamStatus,
    isSelf: row.is_self,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    lastSignInAt: row.last_sign_in_at,
  }
}

function toLink(row: InvitationLinkDb | undefined): CmsInvitationLink {
  if (!row?.token) {
    throw new CmsDataError('unknown', 'The invitation link was not returned.')
  }
  return { id: row.id, token: row.token, expiresAt: row.expires_at }
}

/**
 * The team (015, MASTER_PLAN C-133). Every call is a database function that
 * checks `users.manage` (owner) itself; RLS keeps the tables closed to clients.
 * The own-access calls (`myAccess`, `newCode`) are for any signed-in person.
 */
export function createUsersRepository(request?: H3Event) {
  const client = () => getSupabaseAuthClient(request)

  async function list(): Promise<CmsTeamRow[]> {
    const { data, error } = await client().rpc('cms_users_overview')

    if (error) {
      throw toCmsDataError(error, 'Failed to load the team')
    }

    return (data ?? []).map(row => toTeamRow(row as TeamRowDb))
  }

  /** People who wait for the owner, and open invitations (the badge, and whether to look again). */
  async function waiting(): Promise<{ pending: number, invited: number }> {
    const { data, error } = await client().rpc('cms_users_waiting')

    if (error) {
      throw toCmsDataError(error, 'Failed to count waiting members')
    }

    const row = (data as { pending: number, invited: number }[] | null)?.[0]
    return { pending: row?.pending ?? 0, invited: row?.invited ?? 0 }
  }

  async function invite(email: string, inviteRole: CmsRole): Promise<CmsInvitationLink> {
    const { data, error } = await client().rpc('cms_invitation_create', {
      invite_email: email,
      invite_role: inviteRole,
    })

    if (error) {
      throw toCmsDataError(error, 'Failed to invite')
    }

    return toLink((data as InvitationLinkDb[] | null)?.[0])
  }

  async function renewInvitation(id: string): Promise<CmsInvitationLink> {
    const { data, error } = await client().rpc('cms_invitation_renew', { invitation: id })

    if (error) {
      throw toCmsDataError(error, 'Failed to create a new link')
    }

    return toLink((data as InvitationLinkDb[] | null)?.[0])
  }

  async function cancelInvitation(id: string): Promise<void> {
    const { error } = await client().rpc('cms_invitation_cancel', { invitation: id })

    if (error) {
      throw toCmsDataError(error, 'Failed to cancel the invitation')
    }
  }

  async function approve(userId: string, approveRole: CmsRole, code: string): Promise<CmsApproveResult> {
    const { data, error } = await client().rpc('cms_user_approve', {
      target: userId,
      approve_role: approveRole,
      code,
    })

    if (error) {
      throw toCmsDataError(error, 'Failed to open access')
    }

    if (typeof data !== 'string' || !APPROVE_RESULTS.has(data)) {
      throw new CmsDataError('unknown', 'Unexpected approval result.')
    }

    return data as CmsApproveResult
  }

  async function reject(userId: string): Promise<void> {
    const { error } = await client().rpc('cms_user_reject', { target: userId })

    if (error) {
      throw toCmsDataError(error, 'Failed to refuse the request')
    }
  }

  async function setRole(userId: string, nextRole: CmsRole): Promise<void> {
    const { error } = await client().rpc('cms_user_set_role', { target: userId, next_role: nextRole })

    if (error) {
      throw toCmsDataError(error, 'Failed to change the role')
    }
  }

  async function setStatus(userId: string, nextStatus: Exclude<CmsUserStatus, 'pending'>): Promise<void> {
    const { error } = await client().rpc('cms_user_set_status', { target: userId, next_status: nextStatus })

    if (error) {
      throw toCmsDataError(error, 'Failed to change access')
    }
  }

  async function remove(userId: string): Promise<void> {
    const { error } = await client().rpc('cms_user_remove', { target: userId })

    if (error) {
      throw toCmsDataError(error, 'Failed to remove access')
    }
  }

  /** The caller's own membership, or null without one. */
  async function myAccess(): Promise<CmsMyAccess | null> {
    const { data, error } = await client().rpc('cms_my_access')

    if (error) {
      throw toCmsDataError(error, 'Failed to load your access')
    }

    const row = (data as MyAccessDb[] | null)?.[0]

    if (!row) {
      return null
    }

    return {
      status: toStatus(row.status),
      role: toRole(row.role),
      displayName: row.display_name,
      approvalCode: row.approval_code,
    }
  }

  /** A new code for the caller's waiting request; the old one stops working. */
  async function newCode(): Promise<string> {
    const { data, error } = await client().rpc('cms_my_access_new_code')

    if (error) {
      throw toCmsDataError(error, 'Failed to create a new code')
    }

    if (typeof data !== 'string') {
      throw new CmsDataError('unknown', 'The new code was not returned.')
    }

    return data
  }

  /**
   * Sets the caller's own name (023, C-137); only an active member
   * (`wrong_state` otherwise). Returns the name as saved (trimmed).
   */
  async function setMyName(name: string): Promise<string> {
    const { data, error } = await client().rpc('cms_my_name_set', { new_name: name })

    if (error) {
      throw toCmsDataError(error, 'Failed to save your name')
    }

    if (typeof data !== 'string') {
      throw new CmsDataError('unknown', 'The saved name was not returned.')
    }

    return data
  }

  return {
    list,
    waiting,
    invite,
    renewInvitation,
    cancelInvitation,
    approve,
    reject,
    setRole,
    setStatus,
    remove,
    myAccess,
    newCode,
    setMyName,
  }
}
