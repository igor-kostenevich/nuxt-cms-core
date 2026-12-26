import type { H3Event } from 'h3'
import { getAuthUser } from '../../../app/data/supabase-auth'
import { createUsersRepository } from '../../../app/data/repositories/users.repository'

/**
 * Whether the request comes from an active CMS member (025, C-140): the
 * session of the standard Supabase adapter, then `cms_my_access`. Pending,
 * disabled, a recovery session (C-138) and a site account without membership
 * are visitors. Without a session in the cookies there is no network request.
 * Rejects when it cannot tell: the gate then shows the maintenance page.
 * Nothing is cached between requests.
 */
export async function isActiveCmsMember(event: H3Event): Promise<boolean> {
  const user = await getAuthUser(event)

  if (!user) {
    return false
  }

  const access = await createUsersRepository(event).myAccess()
  return access?.status === 'active'
}
