import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { ACCESS_PATH, isAdminPath } from '../auth/paths'
import { createUsersRepository } from '../data/repositories/users.repository'
import { expectSessionUser } from '../data/session-guard'
import {
  confirmSession,
  onAuthChange,
  sessionIdentity,
  signInWithPassword,
  type SessionIdentity,
} from '../data/supabase-auth'
import {
  confirmLeave,
  discardEditors,
  editorsHaveUnsavedWork,
  loginAfter,
  resumeEditors,
  sessionEndAction,
  suspendEditors,
  type SessionEndAction,
} from './session-end'
import { useAdminSessionState } from './session-state'
import { useAdminI18n } from './useAdminI18n'

/**
 * The one place that decides what an open admin tab does when its session
 * ends or changes (023, C-137; the table is in session-end.ts). Mounted by
 * AdminShell and by Edit Mode; one auth listener per tab, whichever of them is
 * on the page.
 *
 * Leaving is always a full load (011, X-8 / X-14): the admin data of a tab
 * (the SSR payload, useAsyncData and useState caches) holds personal data of
 * submissions and must not outlive the session. `replace`, so Back does not
 * return to a page that showed them.
 *
 * With unsaved work in an editor the tab does not leave: the editors pause at
 * once (inside the auth callback, before their next request) and a dialog asks
 * to sign in again as the same account. After that the membership is read
 * again; work continues only for an active member of the same, ordinary
 * session. A session made by a password recovery link counts as none (X-1).
 * While the tab is mounted, its requests also refuse to leave with any other
 * account's token (session-guard.ts, X-5).
 *
 * The tab's account is remembered when a coordinator mounts, not read from the
 * live session snapshot: a refresh that fails or races with another tab's
 * sign-in must not make the tab forget whose work it holds (C-5). It only says
 * who may continue; whether they may is read from the server every time.
 */

/** The account an admin tab was opened for. */
interface TabAccount {
  id: string
  email: string
}

interface Context {
  /** The CMS user of the session snapshot now (null: none, or not an active member). */
  snapshotUserId: () => string | null
  loginHref: (reason: 'signed_out' | 'session_ended') => string
  /** Reads the session snapshot again; false when it could not be read. */
  refreshSession: () => Promise<boolean>
  memberActive: () => Promise<boolean>
}

export interface ReloginPrompt {
  email: string
  otherAccount: boolean
  /** An editor of the tab holds the changes (it pauses and resumes); otherwise another leave guard of the page asked. */
  editorWork: boolean
}

/** Why the last sign-in from the dialog did not continue: a translation key; `password` puts it under the field. */
export interface ReloginFailure {
  key: string
  password: boolean
}

/** What a sign-in as the tab's account led to. */
type ContinueResult = 'resumed' | 'left' | 'changed' | 'unavailable'

/** How long a leave the page asked about may take before the tab assumes it was cancelled (a «Leave site?» answered «Stay»). */
const LEAVE_TIMEOUT_MS = 4000

// Browser state of the tab (the server never subscribes).
const prompt = shallowRef<ReloginPrompt | null>(null)
const busy = ref(false)
const failure = shallowRef<ReloginFailure | null>(null)
const owner = shallowRef<symbol | null>(null)
const mounted: { id: symbol, context: Context }[] = []
let stop: (() => void) | null = null
let signingOut = false
/** The person confirmed «Sign out without saving» in the CMS's dialog (024). */
let signOutConfirmed = false
let unloading = false
let tabAccount: TabAccount | null = null

function active(): Context | null {
  return mounted.at(-1)?.context ?? null
}

/** The user an ordinary session belongs to; a recovery session is no CMS session. */
function sessionUserOf(identity: SessionIdentity | null): string | null {
  return identity && !identity.recovery ? identity.userId : null
}

function onSession(identity: SessionIdentity | null, initial: boolean) {
  const context = active()

  // Our own sign-in from the dialog: it continues by itself.
  if (!context || busy.value) {
    return
  }

  // On subscribing (each admin page mounts the listener again) a null may only
  // mean the session could not be read — offline with an expired token. Ask
  // once; act only on a session that is really gone (023, R-C-4).
  if (initial && identity === null) {
    setTimeout(() => {
      void confirmSession().then((check) => {
        if (check === 'ended') {
          onSession(null, false)
        }
      })
    }, 0)
    return
  }

  const sessionUser = sessionUserOf(identity)

  if (prompt.value) {
    if (sessionUser && sessionUser === tabAccount?.id) {
      // The same account signed in again (here or in another tab).
      setTimeout(() => {
        void continueWork(context).then((result) => {
          if (result === 'unavailable') {
            failure.value = { key: 'cms.login.unavailable', password: false }
          }
        })
      }, 0)
    } else {
      prompt.value = { ...prompt.value, otherAccount: sessionUser !== null }
    }
    return
  }

  const action = sessionEndAction({
    tabUserId: tabAccount?.id ?? null,
    sessionUserId: sessionUser,
    signedOutHere: signingOut,
    unsavedWork: editorsHaveUnsavedWork(),
  })

  if (action === 'none') {
    return
  }

  // Synchronously, before any editor sends its next request.
  suspendEditors()
  // Auth calls inside the SDK's callback can hang: act after it returns.
  setTimeout(() => act(context, action, sessionUser !== null), 0)
}

function showPrompt(otherAccount: boolean) {
  failure.value = null
  prompt.value = {
    email: tabAccount?.email ?? '',
    otherAccount,
    editorWork: editorsHaveUnsavedWork(),
  }
}

function act(context: Context, action: SessionEndAction, otherAccount: boolean) {
  if (action === 'relogin_ended' || action === 'relogin_other') {
    showPrompt(action === 'relogin_other')
    return
  }

  // Registered last, so it runs after the page's own leave guards: whether one
  // of them asked «Leave site?». If none did, the load goes on, however slow
  // the network, and needs no fallback (C-7).
  let asked = true
  window.addEventListener('beforeunload', (event: BeforeUnloadEvent) => {
    asked = event.defaultPrevented || Boolean(event.returnValue)
  }, { once: true })

  if (action === 'reload') {
    window.location.reload()
  } else if (action === 'signed_out' || action === 'session_ended') {
    if (action === 'signed_out' && signOutConfirmed) {
      // «Sign out without saving» confirmed here (AdminShell): also when the
      // request failed but the SDK dropped the session anyway, the browser
      // does not ask «Leave site?» a second time. Without that confirmation
      // the page's own guards (unsaved texts) still ask.
      confirmLeave()
      discardEditors()
    }

    window.location.replace(context.loginHref(action))
  }

  // Another leave guard of the page (unsaved texts, an import) asked «Leave
  // site?» and the person stayed: the tab must not stay paused without a way
  // on. It gets the same choice as an editor with unsaved work (C-2).
  setTimeout(() => {
    if (!unloading && asked && !prompt.value) {
      showPrompt(otherAccount)
    }
  }, LEAVE_TIMEOUT_MS)
}

/** The tab's account, signed in ordinarily: the identity work may continue under. */
function fitsTab(identity: SessionIdentity | null): identity is SessionIdentity {
  return Boolean(tabAccount && identity && !identity.recovery && identity.userId === tabAccount.id)
}

/** Suspended or removed meanwhile: the access screen explains; the changes are lost (docs/implementation/023-account.md). */
function leaveForAccess() {
  confirmLeave()
  discardEditors()
  window.location.assign(ACCESS_PATH)
}

/**
 * A request of the sign-in's follow-up failed. The failure alone does not say
 * why: the session is read again — still the tab's account, it was the
 * connection (`unavailable`, try again); another account or none, the session
 * changed (C-9). The guard refuses a request of another account's token too
 * (session-guard.ts), so such a failure is the latter.
 */
async function failed(): Promise<ContinueResult> {
  return fitsTab(await sessionIdentity().catch(() => null)) ? 'unavailable' : 'changed'
}

/**
 * After a sign-in as the tab's account: the membership decides whether the
 * work continues. The session is read again after every wait — another tab
 * may sign in meanwhile — and work resumes only on the session that was
 * checked, once the session snapshot has been read again for it. A read that
 * fails is `unavailable`: the editors stay paused with their changes and the
 * person may try again (C-5).
 */
async function continueWork(context: Context): Promise<ContinueResult> {
  const checked = await sessionIdentity()

  if (!fitsTab(checked)) {
    return 'changed'
  }

  let active: boolean

  try {
    active = await context.memberActive()
  } catch {
    return failed()
  }

  if (!fitsTab(await sessionIdentity())) {
    return 'changed'
  }

  if (!active) {
    leaveForAccess()
    return 'left'
  }

  if (!(await context.refreshSession())) {
    return failed()
  }

  const now = await sessionIdentity()

  if (!fitsTab(now) || now.sessionId !== checked.sessionId) {
    return 'changed'
  }

  // The snapshot was read for this session: without the tab's user in it the
  // membership ended in between.
  if (context.snapshotUserId() !== tabAccount?.id) {
    leaveForAccess()
    return 'left'
  }

  prompt.value = null
  failure.value = null
  resumeEditors()
  return 'resumed'
}

/** After the dialog's own sign-in: a session changed meanwhile is decided as any other event. */
async function settle() {
  const identity = await sessionIdentity()

  if (!fitsTab(identity)) {
    onSession(identity, false)
  }
}

export function useAdminSessionEnd() {
  const state = useAdminSessionState()
  const { user } = state
  const { t } = useAdminI18n()
  const id = Symbol('cms-session-end')

  const context: Context = {
    snapshotUserId: () => user.value?.id ?? null,
    loginHref(reason) {
      const route = state.route()
      return state.href(loginAfter(reason, isAdminPath(route.path) ? route.fullPath : null))
    },
    refreshSession: () => state.refresh(),
    async memberActive() {
      const access = await createUsersRepository().myAccess()
      return access?.status === 'active'
    },
  }

  function onPageHide() {
    unloading = true
  }

  /**
   * Back from the back/forward cache (a browser may keep an admin page there
   * despite `no-store`): the page left once, so the leave flag is reset, and
   * the session is checked again — it may have ended or changed meanwhile.
   * Anything but the tab's own ordinary session is then decided as any other
   * event (pause, sign in again, or leave).
   */
  function onPageShow(event: PageTransitionEvent) {
    if (!event.persisted) {
      return
    }

    unloading = false
    void sessionIdentity().catch(() => null).then((identity) => {
      if (!fitsTab(identity)) {
        onSession(identity, false)
      }
    })
  }

  onMounted(() => {
    mounted.push({ id, context })
    owner.value = id

    // A page mounts with the account it was loaded for. Without one in the
    // snapshot (a refresh failed), the tab keeps the account it had.
    if (user.value) {
      tabAccount = { id: user.value.id, email: user.value.email }
    }

    // The requests of this tab go only as its user (session-guard.ts).
    expectSessionUser(tabAccount?.id ?? null)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onPageShow)
    stop ??= onAuthChange(onSession)
  })

  onBeforeUnmount(() => {
    window.removeEventListener('pagehide', onPageHide)
    window.removeEventListener('pageshow', onPageShow)
    const index = mounted.findIndex(entry => entry.id === id)

    if (index !== -1) {
      mounted.splice(index, 1)
    }

    owner.value = mounted.at(-1)?.id ?? null

    if (!mounted.length) {
      stop?.()
      stop = null
      expectSessionUser(null)
    }
  })

  /**
   * «Sign out» pressed in this tab: the coming SIGNED_OUT is ours. `confirmed`:
   * the person agreed to lose unsaved changes in the CMS's dialog.
   */
  function signingOutHere(value: boolean, confirmed = false) {
    signingOut = value
    signOutConfirmed = value && confirmed
  }

  /**
   * After a failed «Sign out»: whether the session is gone all the same (the
   * SDK drops it locally when the request fails), so this is a sign-out too.
   * A session that could not be read (an expired token, offline) is not gone:
   * it is still in the browser and comes back with the network.
   */
  async function signedOutAnyway(): Promise<boolean> {
    return (await confirmSession().catch(() => 'failure')) === 'ended'
  }

  /** Leaves the admin after «Sign out» here. */
  function leave() {
    window.location.replace(context.loginHref('signed_out'))
  }

  async function signIn(password: string) {
    const current = prompt.value

    if (!current || busy.value) {
      return
    }

    busy.value = true
    failure.value = null
    let result: ContinueResult

    try {
      const signedIn = await signInWithPassword(current.email, password)

      if (!signedIn.ok) {
        // The account is fixed here: a refusal is about the password.
        failure.value = signedIn.reason === 'rate_limited'
          ? { key: 'cms.login.rateLimited', password: false }
          : { key: 'cms.relogin.invalid', password: true }
        return
      }

      result = await continueWork(context)
    } catch {
      // The sign-in request itself failed (offline, a 5xx). No session yet is
      // the state the dialog opened in; only another account's is a change.
      const identity = await sessionIdentity().catch(() => null)
      result = identity && !fitsTab(identity) ? 'changed' : 'unavailable'
    } finally {
      busy.value = false
    }

    if (result === 'unavailable') {
      failure.value = { key: 'cms.login.unavailable', password: false }
    }

    // Events were ignored while the dialog signed in: a session that changed
    // meanwhile is decided now (the text then says another account is active).
    if (result === 'changed' && prompt.value) {
      await settle()

      if (prompt.value && !prompt.value.otherAccount) {
        failure.value = { key: 'cms.relogin.retry', password: false }
      }
    }
  }

  /** Drops the unsaved changes and leaves: to the login, or — another account signed in — to this address for it. */
  function leaveWithoutSaving() {
    const other = prompt.value?.otherAccount
    // Confirmed here: the browser does not ask «Leave site?» again.
    confirmLeave()
    discardEditors()

    if (other) {
      window.location.reload()
    } else {
      window.location.replace(context.loginHref('session_ended'))
    }
  }

  return {
    /** Only one mounted coordinator shows the dialog. */
    showsPrompt: computed(() => owner.value === id && prompt.value !== null),
    prompt,
    busy,
    failure,
    /** The failure, translated. */
    failureText: computed(() => failure.value ? t(failure.value.key) : null),
    signIn,
    leaveWithoutSaving,
    signingOutHere,
    signedOutAnyway,
    leave,
  }
}
