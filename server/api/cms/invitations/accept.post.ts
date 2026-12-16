import { cmsConfig } from '#cms/config'
import { createError, defineEventHandler, readBody, setResponseHeader } from 'h3'
import type { CmsInvitationAcceptStatus } from '../../../../app/types/users'
import { getAuthUser } from '../../../../app/data/supabase-auth'
import { getCmsServiceClient } from '../../../cms/supabase'
import {
  REFUSAL_STATUS,
  acceptPath,
  finalizeRecovery,
  hashToken,
  readName,
  readPassword,
  readToken,
} from '../../../cms/invitations'

/**
 * POST /api/cms/invitations/accept (015, MASTER_PLAN C-133, C-134): turns an
 * invitation into a membership that waits for the owner (`pending`).
 *
 * - Signed in: the person accepts with their own account, only if its email is
 *   the invitation's. Passwords of existing accounts are never set here.
 * - Not signed in, no account with this email, Auth only for the CMS: the
 *   account is created with the password the person chose, its email marked
 *   confirmed by the owner's invitation (documented contract, `auth.siteAccounts`).
 *
 * The database checks the invitation again in the transaction that creates the
 * membership (`cms_invitation_finalize`): a link renewed or cancelled meanwhile
 * makes no membership. An account created by this request is deleted again only
 * when the refusal is certain and the account has no membership (C-2,
 * `finalizeRecovery`); an uncertain outcome keeps it for a retry. A repeat
 * after success answers `pending` (idempotent).
 */
export default defineEventHandler(async (event): Promise<{ status: CmsInvitationAcceptStatus, email: string }> => {
  setResponseHeader(event, 'cache-control', 'private, no-store')

  const body = await readBody<{ token?: unknown, name?: unknown, password?: unknown }>(event).catch(() => null)
  const token = readToken(body?.token)

  if (!token) {
    throw createError({ statusCode: 410, statusMessage: 'invitation_invalid' })
  }

  const name = readName(body?.name)

  if (!name) {
    throw createError({ statusCode: 400, statusMessage: 'name_required' })
  }

  const service = getCmsServiceClient()

  if (!service) {
    throw createError({ statusCode: 503, statusMessage: 'unavailable' })
  }

  const tokenHash = hashToken(token)
  const inspected = await service.rpc('cms_invitation_inspect', { token_hash: tokenHash })

  if (inspected.error) {
    throw createError({ statusCode: 502, statusMessage: 'unavailable' })
  }

  const row = inspected.data?.[0]
  const session = await getAuthUser(event)
  const path = acceptPath(
    row ? { email: row.email, expired: row.expired, accountExists: row.account_exists } : null,
    session,
    cmsConfig.auth.siteAccounts,
  )

  if (path.kind === 'refuse') {
    // A repeat by the signed-in person after success: the invitation is gone,
    // the membership is there — finalize answers `pending` for it.
    if (!(path.reason === 'invitation_invalid' && session)) {
      throw createError({ statusCode: REFUSAL_STATUS[path.reason], statusMessage: path.reason })
    }
  }

  let createdId: string | null = null
  let memberId: string

  if (path.kind === 'new') {
    const password = readPassword(body?.password)

    if (!password || !row) {
      throw createError({ statusCode: 400, statusMessage: 'weak_password' })
    }

    const created = await service.auth.admin.createUser({
      email: row.email,
      password,
      email_confirm: true,
      app_metadata: { cms_invited: true },
    })

    if (created.error || !created.data.user) {
      const code = created.error?.code
      if (code === 'email_exists' || code === 'user_already_exists') {
        throw createError({ statusCode: 409, statusMessage: 'account_exists' })
      }
      if (code === 'weak_password') {
        throw createError({ statusCode: 400, statusMessage: 'weak_password' })
      }
      throw createError({ statusCode: 502, statusMessage: 'unavailable' })
    }

    createdId = created.data.user.id
    memberId = createdId
  } else {
    memberId = session!.id
  }

  const finalized = await service.rpc('cms_invitation_finalize', {
    token_hash: tokenHash,
    member: memberId,
    member_name: name,
  })

  if (finalized.error) {
    const code = finalized.error.code || undefined

    if (createdId) {
      // What actually happened to the account this request created.
      const checked = await service.rpc('cms_member_status', { member: createdId })
      const recovery = finalizeRecovery(code, checked.error ? undefined : (checked.data ?? null))

      if (recovery.kind === 'member') {
        return { status: recovery.status === 'pending' ? 'pending' : 'already_member', email: row?.email ?? '' }
      }

      if (recovery.kind === 'delete') {
        await service.auth.admin.deleteUser(createdId).catch(() => undefined)
        throw createError({
          statusCode: recovery.failure === 'invitation_invalid' ? 410 : 400,
          statusMessage: recovery.failure,
        })
      }

      // Unknown: the account stays; the page offers a retry and the sign-in.
      throw createError({ statusCode: 503, statusMessage: 'accept_uncertain' })
    }

    throw createError({
      statusCode: code === 'CMSIN' ? 410 : code === '22023' ? 400 : 502,
      statusMessage: code === 'CMSIN' ? 'invitation_invalid' : code === '22023' ? 'name_required' : 'unavailable',
    })
  }

  return {
    status: finalized.data === 'already_member' ? 'already_member' : 'pending',
    email: row?.email ?? session?.email ?? '',
  }
})
