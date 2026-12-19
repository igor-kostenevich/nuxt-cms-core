import { readDisplayName } from '../auth/display-name'
import { CmsDataError } from '../data/errors'
import { createUsersRepository } from '../data/repositories/users.repository'
import { changePassword as changeOwnPassword, sessionIdentity, type PasswordResult } from '../data/supabase-auth'
import { useAdminSessionState } from './session-state'

export type NameResult =
  | { ok: true, name: string }
  | { ok: false, reason: 'invalid' | 'account_changed' | 'wrong_state' | 'failure' }

/**
 * «My account» (023, C-137): the signed-in person's name and password. Every
 * action is for the account the page was opened for: if this browser signed
 * in as someone else meanwhile, nothing is sent (`account_changed`) and the
 * session coordinator takes the tab over.
 */
export function useAdminAccount() {
  const users = createUsersRepository()
  const state = useAdminSessionState()

  async function sameAccount(openedFor: string): Promise<boolean> {
    return (await sessionIdentity())?.userId === openedFor
  }

  async function saveName(openedFor: string, value: string): Promise<NameResult> {
    const name = readDisplayName(value)

    if (!name) {
      return { ok: false, reason: 'invalid' }
    }

    if (!(await sameAccount(openedFor))) {
      return { ok: false, reason: 'account_changed' }
    }

    try {
      const saved = await users.setMyName(name)
      // The sidebar's foot and every name of this tab read the session snapshot.
      // Saved, but the snapshot could not be read again (C-5): it keeps the
      // account; only the name the server has just stored is put in (C-11).
      if (!(await state.refresh())) {
        state.putName(openedFor, saved)
      }

      return { ok: true, name: saved }
    } catch (error) {
      if (error instanceof CmsDataError && error.code === 'wrong_state') {
        return { ok: false, reason: 'wrong_state' }
      }
      return { ok: false, reason: 'failure' }
    }
  }

  function changePassword(openedFor: string, email: string, current: string, next: string): Promise<PasswordResult> {
    return changeOwnPassword(openedFor, email, current, next)
  }

  return { saveName, changePassword }
}
