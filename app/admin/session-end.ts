/**
 * What an open admin tab does when its session changes (023, C-137). One
 * decision for every auth event: it compares who the session belongs to with
 * the user this tab was opened for — not the name of the event, so a repeated
 * sign-in of the same user changes nothing and cannot loop.
 *
 * | The session now           | No unsaved work         | Unsaved work in an editor |
 * | ------------------------- | ----------------------- | ------------------------- |
 * | the same user             | nothing                 | nothing                   |
 * | none, «Sign out» here     | login, «signed out»     | login, after a question   |
 * | none (elsewhere, revoked) | login, «session ended»  | pause + sign in again     |
 * | another user              | reload the address      | pause + sign in again     |
 *
 * «Sign out» here with unsaved work: the sidebar asks first (the Settings
 * form, 024) and drops the changes only after the sign-out succeeded (or the
 * SDK dropped the session although the request failed: a sign-out too); a modal
 * editor makes the sidebar inert and Edit Mode asks before Exit. Lost
 * membership is the access watch's (015), not this.
 */
export type SessionEndAction =
  | 'none'
  | 'signed_out'
  | 'session_ended'
  | 'reload'
  | 'relogin_ended'
  | 'relogin_other'

export interface SessionEndInput {
  /** The CMS user this tab was opened for; null on a page without one. */
  tabUserId: string | null
  /** Who the browser session belongs to now; null without a session. */
  sessionUserId: string | null
  /** «Sign out» was pressed in this tab. */
  signedOutHere: boolean
  /** An editor of this tab holds changes the server does not have. */
  unsavedWork: boolean
}

export function sessionEndAction(input: SessionEndInput): SessionEndAction {
  if (!input.tabUserId || input.sessionUserId === input.tabUserId) {
    return 'none'
  }

  if (input.sessionUserId === null) {
    if (input.signedOutHere) {
      return 'signed_out'
    }

    return input.unsavedWork ? 'relogin_ended' : 'session_ended'
  }

  return input.unsavedWork ? 'relogin_other' : 'reload'
}

/** The login address after a session ended: why, and where to come back (an admin path). */
export function loginAfter(reason: 'signed_out' | 'session_ended', back: string | null): { path: string, query: Record<string, string> } {
  const query: Record<string, string> = { reason }

  if (reason === 'session_ended' && back) {
    query.redirect = back
  }

  return { path: '/admin/login', query }
}

/**
 * An editor host (Edit Mode, the entry dialog, the Settings form of 024
 * through useAdminUnsavedGuard) as the coordinator sees it.
 * `suspend` must take effect at once: it runs inside the auth callback,
 * before the next request of the editor can leave.
 */
export interface EditorGuard {
  hasUnsavedWork(): boolean
  suspend(): void
  resume(): void
  /** Drops the local changes (leaving without saving), so the page can unload. */
  discard(): void
}

// Browser only: a tab has one app. The server never registers a host.
const hosts = new Set<EditorGuard>()
let paused = false

export function registerEditorGuard(guard: EditorGuard): () => void {
  hosts.add(guard)

  // A host opened while the tab waits for a sign-in (a dialog opened behind
  // the prompt cannot happen, but a late mount can) starts paused.
  if (paused) {
    guard.suspend()
  }

  return () => {
    hosts.delete(guard)
  }
}

export function editorsHaveUnsavedWork(): boolean {
  return [...hosts].some(guard => guard.hasUnsavedWork())
}

export function suspendEditors() {
  paused = true
  hosts.forEach(guard => guard.suspend())
}

export function resumeEditors() {
  paused = false
  hosts.forEach(guard => guard.resume())
}

export function discardEditors() {
  hosts.forEach(guard => guard.discard())
}

/** The tab waits for the person to sign in again (or to leave); other watchers keep still meanwhile. */
export function editorsPaused(): boolean {
  return paused
}

let leaving = false

/**
 * The person confirmed «Leave without saving» in the CMS's own dialog: the
 * tab's other leave guards (beforeunload of the Texts screen, an import) do
 * not ask the browser's question again.
 */
export function confirmLeave() {
  leaving = true
}

export function leaveConfirmed(): boolean {
  return leaving
}
