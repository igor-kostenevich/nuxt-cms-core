import { CmsDataError } from '../data/errors'
import type { EditorRepository } from './engine'

/**
 * The repository the engine gets: while the editor is paused (023) every call
 * is refused before it is sent — also the next step of an operation started
 * earlier (save → publish). The check runs right before each call, so it sees
 * a pause set by the auth callback just before.
 */
export function pausable(repository: EditorRepository, paused: () => boolean): EditorRepository {
  return new Proxy(repository, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver)

      if (typeof value !== 'function') {
        return value
      }

      return (...args: unknown[]) => {
        if (!paused()) {
          return value.apply(target, args)
        }

        // The release on tab close still goes (R-18): it uses the token cached
        // for this tab's user and refuses any other (unload-release.ts), so a
        // tab leaving after its session ended frees the lock as before 023.
        if (property === 'releaseLockOnUnload') {
          return value.apply(target, args)
        }

        return Promise.reject(new CmsDataError('auth_rejected', 'The editor is paused until you sign in again.'))
      }
    },
  })
}
