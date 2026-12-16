import { cmsConfig } from '#cms/config'
import { createError, defineEventHandler, readBody, setResponseHeader } from 'h3'
import type { CmsInvitationInfo } from '../../../../app/types/users'
import { getCmsServiceClient } from '../../../cms/supabase'
import { hashToken, readToken } from '../../../cms/invitations'

/**
 * POST /api/cms/invitations/inspect (015): what the invitation page shows —
 * the email, the role, whether the link is still valid and whether an account
 * with this email exists. Reads only; a POST so the token never sits in a URL.
 * Unknown, replaced or cancelled links answer 410 alike.
 */
export default defineEventHandler(async (event): Promise<CmsInvitationInfo> => {
  setResponseHeader(event, 'cache-control', 'private, no-store')

  const body = await readBody<{ token?: unknown }>(event).catch(() => null)
  const token = readToken(body?.token)

  if (!token) {
    throw createError({ statusCode: 410, statusMessage: 'invitation_invalid' })
  }

  const service = getCmsServiceClient()

  if (!service) {
    throw createError({ statusCode: 503, statusMessage: 'unavailable' })
  }

  const { data, error } = await service.rpc('cms_invitation_inspect', { token_hash: hashToken(token) })

  if (error) {
    throw createError({ statusCode: 502, statusMessage: 'unavailable' })
  }

  const row = data?.[0]

  if (!row) {
    throw createError({ statusCode: 410, statusMessage: 'invitation_invalid' })
  }

  return {
    email: row.email,
    role: row.role as CmsInvitationInfo['role'],
    expiresAt: row.expires_at,
    expired: row.expired,
    accountExists: row.account_exists,
    siteAccounts: cmsConfig.auth.siteAccounts,
  }
})
