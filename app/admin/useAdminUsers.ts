import { computed, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import { useAsyncData, useRequestEvent, useRouter } from '#imports'
import { ACCESS_PATH, INVITE_PATH } from '../auth/paths'
import { editorsPaused } from './session-end'
import { createInvitationsRepository } from '../data/repositories/invitations.repository'
import { createUsersRepository } from '../data/repositories/users.repository'
import type { CmsRole } from '../types/auth'
import type { CmsMyAccess, CmsTeamRow } from '../types/users'

/**
 * The team (015, MASTER_PLAN C-133): the owner's screen, the menu badge, the
 * person's own access and the invitation page. Pages use these composables,
 * never the repositories (UI → Composable → Repository).
 */

const LIST_KEY = 'cms:admin-users'
const WAITING_KEY = 'cms:admin-users:waiting'
const MY_ACCESS_KEY = 'cms:admin-my-access'

/** How often an open screen looks again while something is unfinished (an invitation, a request). */
const LIVE_REFRESH_MS = 12_000

function repository() {
  return createUsersRepository(import.meta.server ? useRequestEvent() : undefined)
}

/** Waiting members first, then the team, then invitations; by name or email. */
export function sortTeam(rows: CmsTeamRow[]): CmsTeamRow[] {
  const rank = (row: CmsTeamRow) => (row.status === 'pending' ? 0 : row.kind === 'member' ? 1 : 2)
  const label = (row: CmsTeamRow) => (row.displayName ?? row.email).toLowerCase()
  // A plain comparison, not localeCompare: the server and the browser may
  // collate differently, and the order must match for hydration.
  const byLabel = (a: CmsTeamRow, b: CmsTeamRow) => (label(a) < label(b) ? -1 : label(a) > label(b) ? 1 : 0)

  return [...rows].sort((a, b) => rank(a) - rank(b) || byLabel(a, b) || (a.id < b.id ? -1 : 1))
}

/** The link the owner copies; the token stays in the fragment (never sent to a server in a URL). */
export function invitationUrl(origin: string, token: string): string {
  return `${origin}${INVITE_PATH}#t=${token}`
}

/** Whether this row is the only active owner: its role and access cannot change. */
export function isLastOwner(row: CmsTeamRow, rows: CmsTeamRow[]): boolean {
  if (row.kind !== 'member' || row.role !== 'owner' || row.status !== 'active') {
    return false
  }
  return rows.filter(other => other.kind === 'member' && other.role === 'owner' && other.status === 'active').length === 1
}

/**
 * Looks again while `active()` holds: when the tab becomes visible and every
 * LIVE_REFRESH_MS. Never two requests at once; timers and listeners go with
 * the component. Browser only.
 */
function useLiveRefresh(active: () => boolean, refresh: () => Promise<unknown>, everyMs = LIVE_REFRESH_MS) {
  if (import.meta.server) {
    return
  }

  let timer: ReturnType<typeof setInterval> | undefined
  let running = false

  async function tick() {
    if (running || !active() || document.visibilityState !== 'visible') {
      return
    }
    running = true
    try {
      await refresh()
    } catch {
      // Offline or a failed read: the next tick tries again.
    } finally {
      running = false
    }
  }

  function onVisible() {
    void tick()
  }

  onMounted(() => {
    document.addEventListener('visibilitychange', onVisible)
    timer = setInterval(() => void tick(), everyMs)
  })

  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', onVisible)
    clearInterval(timer)
  })
}

export function useAdminUsers(enabled: Ref<boolean>) {
  const users = repository()
  const query = useAsyncData(LIST_KEY, () => (enabled.value ? users.list() : Promise.resolve([])), {
    default: () => [] as CmsTeamRow[],
    watch: [enabled],
  })
  const waiting = useAsyncData(WAITING_KEY, () => (enabled.value ? users.waiting() : Promise.resolve({ pending: 0, invited: 0 })), {
    default: () => ({ pending: 0, invited: 0 }),
    watch: [enabled],
  })

  const rows = computed(() => sortTeam(query.data.value))
  const summary = computed(() => ({
    active: rows.value.filter(row => row.kind === 'member' && row.status === 'active').length,
    pending: rows.value.filter(row => row.status === 'pending').length,
    invited: rows.value.filter(row => row.kind === 'invitation').length,
  }))

  async function refresh() {
    // A newer refresh cancels an older one in flight (useAsyncData dedupe):
    // an old answer never replaces a newer list.
    await Promise.all([query.refresh(), waiting.refresh()])
  }

  // Someone may accept an invitation any moment: the owner sees the request
  // without reloading (S-2), only while something is unfinished.
  useLiveRefresh(
    () => enabled.value && rows.value.some(row => row.status === 'pending' || row.status === 'invited'),
    refresh,
  )

  /** Runs a change and reloads the list (also after a refusal: the state may have moved). */
  async function change<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action()
    } finally {
      await refresh()
    }
  }

  return {
    rows,
    summary,
    pending: query.pending,
    error: query.error,
    ready: Promise.all([query, waiting]).then(() => undefined),
    refresh,
    invite: (email: string, role: CmsRole) => change(() => users.invite(email, role)),
    renewInvitation: (id: string) => change(() => users.renewInvitation(id)),
    cancelInvitation: (id: string) => change(() => users.cancelInvitation(id)),
    approve: (id: string, role: CmsRole, code: string) => change(() => users.approve(id, role, code)),
    reject: (id: string) => change(() => users.reject(id)),
    setRole: (id: string, role: CmsRole) => change(() => users.setRole(id, role)),
    setStatus: (id: string, status: 'active' | 'disabled') => change(() => users.setStatus(id, status)),
    remove: (id: string) => change(() => users.remove(id)),
  }
}

/** The number on «Користувачі» in the menu: people who wait for the owner. */
export function useAdminPendingUsers(enabled: Ref<boolean>) {
  const query = useAsyncData(WAITING_KEY, () => (enabled.value ? repository().waiting() : Promise.resolve({ pending: 0, invited: 0 })), {
    default: () => ({ pending: 0, invited: 0 }),
    watch: [enabled],
  })

  useLiveRefresh(
    () => enabled.value && query.data.value.pending + query.data.value.invited > 0,
    () => query.refresh(),
  )

  return { pending: computed(() => query.data.value.pending) }
}

/**
 * Answers in the order of the requests, not of their arrival: each request
 * takes a number, and only the latest one may apply its answer (C-4: an older
 * read never overwrites a newer approval code).
 */
export function createLatest() {
  let current = 0
  return {
    /** A number for a new request; it supersedes all earlier ones. */
    take: () => ++current,
    isLatest: (taken: number) => taken === current,
    /** Whether any request was taken yet. */
    started: () => current > 0,
  }
}

/**
 * The signed-in person's own access (`/admin/access`): read through
 * useAsyncData (in the SSR payload, not read twice), looked at again every
 * 20 s while it waits. A new code wins over an older read still in flight
 * (C-4): every read carries a number, and only the latest one is applied.
 */
export function useAdminMyAccess() {
  const users = repository()
  const query = useAsyncData(MY_ACCESS_KEY, () => users.myAccess())
  const access = ref<CmsMyAccess | null>(query.data.value ?? null)
  const renewing = ref(false)
  const latest = createLatest()

  // The first read (server or client) becomes the state once it arrives.
  void Promise.resolve(query).then(() => {
    if (!latest.started()) {
      access.value = query.data.value ?? null
    }
  })

  /** Reads again; an answer older than a later read or a new code is dropped. */
  async function check(): Promise<CmsMyAccess | null> {
    // While a new code is being made, a read could only bring the old one back.
    if (renewing.value) {
      return access.value
    }
    const mine = latest.take()
    const next = await users.myAccess()
    if (latest.isLatest(mine)) {
      access.value = next
    }
    return access.value
  }

  async function newCode(): Promise<void> {
    if (renewing.value) {
      return
    }
    renewing.value = true
    const mine = latest.take()
    try {
      const code = await users.newCode()
      if (latest.isLatest(mine) && access.value) {
        access.value = { ...access.value, approvalCode: code }
      }
    } finally {
      renewing.value = false
    }
  }

  useLiveRefresh(() => access.value?.status === 'pending' && !renewing.value, check, 20_000)

  return {
    access,
    error: query.error,
    ready: Promise.resolve(query).then(() => undefined),
    renewing,
    check,
    newCode,
  }
}

/** The invitation page: the token routes, the browser's own session, and the person's membership. */
export function useAdminInvitation() {
  const invitations = createInvitationsRepository()
  const users = createUsersRepository()

  return {
    inspect: invitations.inspect,
    accept: invitations.accept,
    account: invitations.account,
    signIn: invitations.signIn,
    signOut: invitations.signOut,
    /** The signed-in person's membership, or null (none, or no session). */
    myAccess: () => users.myAccess().catch(() => null),
  }
}

/**
 * An open admin or Edit Mode notices a lost access (suspended, removed): on
 * returning to the tab, on navigation, and every two minutes it reads its own
 * membership and, if it is no longer active, opens the access screen with a
 * full load (no stale admin state stays). Privileges are gone in the database
 * at once (C-16); this only makes the screen say so (015).
 */
export function useAdminAccessWatch() {
  if (import.meta.server) {
    return
  }

  const users = createUsersRepository()
  const router = useRouter()
  let lastCheck = 0
  let timer: ReturnType<typeof setInterval> | undefined
  let stopRoute: (() => void) | undefined

  async function check(minAge = 0) {
    // The session ended or changed and the tab waits for a sign-in (023): the
    // session coordinator decides; a read now would be about another account.
    if (Date.now() - lastCheck < minAge || editorsPaused()) {
      return
    }
    lastCheck = Date.now()

    try {
      const access = await users.myAccess()
      if (access?.status !== 'active') {
        window.location.assign(ACCESS_PATH)
      }
    } catch {
      // Offline or a failed read: the next check tries again; the database still refuses.
    }
  }

  function onVisible() {
    if (document.visibilityState === 'visible') {
      void check(5_000)
    }
  }

  onMounted(() => {
    lastCheck = Date.now()
    document.addEventListener('visibilitychange', onVisible)
    timer = setInterval(() => void check(), 120_000)
    stopRoute = router.afterEach(() => void check(30_000))
  })

  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', onVisible)
    clearInterval(timer)
    stopRoute?.()
  })
}
