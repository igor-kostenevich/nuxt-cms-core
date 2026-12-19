export type CmsDataErrorCode =
  | 'not_found'
  | 'permission_denied'
  /**
   * The backend refused the session token itself (expired, revoked or malformed
   * JWT), before it looked at any permission (023, C-137). The session is
   * checked again; the action is not repeated automatically.
   */
  | 'auth_rejected'
  /** The backend rejected the value: not a content object, over the size limit, bad locale. */
  | 'validation'
  /** The write would replace data the caller did not confirm replacing (Restore over a draft). */
  | 'conflict'
  /** Another user's editing session holds the Content Lock. */
  | 'locked'
  /** This editing session no longer holds the lock: taken over or force-unlocked. */
  | 'lock_lost'
  /** The media item is used on the site and cannot be deleted (C-77, 014). */
  | 'media_in_use'
  /** The address (slug) of an entry is taken by another entry in that language (014). */
  | 'slug_taken'
  | 'entry_live'
  /** The schema of the site changed since this tab loaded (a new deployment, 010c, C-121). */
  | 'schema_changed'
  /** The schema of this build could not be written into the database (the sync failed; 020-8). */
  | 'schema_sync'
  /** The item changed since it was confirmed (another draft, a publication, a language): look again (020). */
  | 'changed'
  /** A publication would leave texts of an active language untranslated (020-2). */
  | 'incomplete'
  /** The site must keep at least one active owner (015). */
  | 'last_owner'
  /** Your own access is not changed on the team screen (015). */
  | 'self'
  /** The person already has access or waits for it (015). */
  | 'already_member'
  /** Too many actions in a short time (015: invitations). */
  | 'rate_limited'
  /** The action does not fit the member's state, e.g. a waiting member is changed before access opens (015). */
  | 'wrong_state'
  | 'unknown'

/** Serializable part of a CmsDataError, kept in `data` so the code survives wrapping. */
export interface CmsDataErrorData {
  cmsCode: CmsDataErrorCode
}

/**
 * The only error type the Data Layer exposes. Backend-specific errors are
 * translated into this by the adapter, so UI and composables never see
 * PostgREST codes or SDK types.
 *
 * Deliberately one class with a code instead of a class hierarchy: nothing in
 * the CMS currently branches on more than the code.
 *
 * useAsyncData wraps a thrown error with createError(): the class and `cause`
 * are lost, and only `message` and `data` reach the SSR payload. The code is
 * therefore duplicated in `data`, where both the wrapper and the payload keep it.
 */
export class CmsDataError extends Error {
  readonly code: CmsDataErrorCode
  readonly data: CmsDataErrorData

  constructor(code: CmsDataErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'CmsDataError'
    this.code = code
    this.data = { cmsCode: code }
  }
}
