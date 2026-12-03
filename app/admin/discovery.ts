import type {
  CmsDiscoveryClaim,
  CmsDiscoveryFailure,
  CmsFieldsTarget,
} from '../data/repositories/field-discovery.repository'
import { DISCOVERY_QUERY, DISCOVERY_TOKEN_QUERY, discoveryOutcome, type DiscoveryOutcome } from './discovery-protocol'

/**
 * The admin side of field discovery (010c-2, MASTER_PLAN C-123): a queue that
 * scans one target at a time in a hidden iframe of Edit Mode's discovery mode.
 * The lease in the database keeps two tabs (or two people) from scanning the
 * same target; this queue keeps one tab from opening more than one frame.
 */

/** A page by its declared path; a type by the route prefix of its entries (`/blog/`). */
export interface DiscoveryTask {
  target: CmsFieldsTarget
  path: string
  /** Scan even when the registry is current (the "Refresh fields" action). */
  force?: boolean
}

/**
 * `stale_build`: this tab runs older code than the synced schema, so nothing
 * was written (C-121 order); a reload of the admin is the fix, not a retry.
 */
export type DiscoveryResultStatus = 'fresh' | 'saved' | 'changed' | 'superseded' | 'empty' | 'busy' | 'failed' | 'stale_build'

export interface DiscoveryResult {
  target: CmsFieldsTarget
  status: DiscoveryResultStatus
  reason?: CmsDiscoveryFailure
}

export interface DiscoveryDeps {
  claim(target: CmsFieldsTarget, options: { force: boolean, previousToken: string | null }): Promise<CmsDiscoveryClaim>
  fail(target: CmsFieldsTarget, token: string, reason: CmsDiscoveryFailure): Promise<unknown>
  /** Renders `url` in a frame and resolves with what it reports, or a failure. */
  run(url: string, scanId: string, timeoutMs: number): Promise<DiscoveryOutcome>
  /** Waits for a moment the browser is idle, so the admin stays responsive. */
  idle(): Promise<void>
  scanId(): string
}

export interface DiscoveryQueueOptions {
  /** Attempts after the first one that timed out or failed to load. */
  retries: number
  timeoutMs: number
}

/** Failures a retry cannot change: the page has no CMS content, or the site forbids frames. */
const FINAL: readonly CmsDiscoveryFailure[] = ['unbound', 'blocked']

function targetId(target: CmsFieldsTarget): string {
  return 'page' in target ? `page:${target.page}` : `type:${target.type}`
}

/** The Edit Mode address of a scan: the page, or the entry the lease chose. */
export function discoveryUrl(task: DiscoveryTask, claim: Extract<CmsDiscoveryClaim, { status: 'claimed' }>, scanId: string): string {
  const query = new URLSearchParams()
  let path = task.path

  if ('type' in task.target && claim.entry) {
    // The editor finds the entry by id and moves to its address; a draft
    // without an address keeps this placeholder.
    path = `${task.path}${claim.entry.slug ?? 'entry'}`
    query.set('entry', claim.entry.id)
  }

  query.set(DISCOVERY_QUERY, scanId)
  query.set(DISCOVERY_TOKEN_QUERY, claim.token)

  return `/admin/edit${path.startsWith('/') ? path : `/${path}`}?${query.toString()}`
}

/** Scans one target: claims, renders, retries a timeout, records a failure. */
export async function scanTarget(task: DiscoveryTask, deps: DiscoveryDeps, options: DiscoveryQueueOptions): Promise<DiscoveryResult> {
  let token: string | null = null
  let reason: CmsDiscoveryFailure = 'timeout'
  let last: DiscoveryResultStatus | null = null

  for (let attempt = 0; attempt <= options.retries; attempt++) {
    const claim = await deps.claim(task.target, { force: Boolean(task.force) && attempt === 0, previousToken: token })

    if (claim.status !== 'claimed') {
      // `fresh` after a retry: another scan finished it meanwhile.
      return { target: task.target, status: claim.status === 'fresh' && last ? last : claim.status }
    }

    token = claim.token
    const scanId = deps.scanId()
    const outcome = await deps.run(discoveryUrl(task, claim, scanId), scanId, options.timeoutMs)

    if (outcome.status === 'saved' || outcome.status === 'superseded' || outcome.status === 'stale_build') {
      return { target: task.target, status: outcome.status }
    }

    if (outcome.status === 'changed') {
      // Saved, but the page changed during the scan: once more for a current registry.
      last = 'changed'
      continue
    }

    // A failure after a `changed` save: the page is not current after all.
    last = null

    if (outcome.status === 'failed') {
      reason = outcome.reason

      if (FINAL.includes(reason)) {
        break
      }

      continue
    }

    // `stale_scan`: the lease ran out (a very slow page); a new one.
    token = null
    reason = 'timeout'
  }

  if (last === 'changed') {
    return { target: task.target, status: 'changed' }
  }

  if (token) {
    await deps.fail(task.target, token, reason).catch(() => undefined)
  }

  return { target: task.target, status: 'failed', reason }
}

/**
 * One frame at a time, in idle time. Each target is scanned once per run;
 * adding one already waiting returns the same result.
 */
export function createDiscoveryQueue(deps: DiscoveryDeps, options: DiscoveryQueueOptions, onChange: () => void = () => undefined) {
  const waiting = new Map<string, { task: DiscoveryTask, promise: Promise<DiscoveryResult>, resolve: (result: DiscoveryResult) => void }>()
  const order: string[] = []
  let running = false
  let total = 0
  let done = 0
  const failed = new Map<string, DiscoveryResult>()
  let staleBuild = false

  async function drain() {
    if (running) {
      return
    }

    running = true
    onChange()

    while (order.length > 0) {
      const id = order[0]!
      const item = waiting.get(id)!
      await deps.idle()

      let result: DiscoveryResult

      try {
        result = await scanTarget(item.task, deps, options)
      } catch {
        result = { target: item.task.target, status: 'failed', reason: 'load' }
      }

      order.shift()
      waiting.delete(id)
      done++

      if (result.status === 'failed') {
        failed.set(id, result)
      } else {
        failed.delete(id)
      }

      staleBuild ||= result.status === 'stale_build'

      item.resolve(result)
      onChange()
    }

    running = false
    total = 0
    done = 0
    onChange()
  }

  /** Adds targets; resolves with their results once each is scanned. */
  function add(tasks: DiscoveryTask[]): Promise<DiscoveryResult[]> {
    const promises = tasks.map((task) => {
      const id = targetId(task.target)
      const found = waiting.get(id)

      if (found) {
        found.task.force ||= task.force
        return found.promise
      }

      let resolve!: (result: DiscoveryResult) => void
      const promise = new Promise<DiscoveryResult>((done) => {
        resolve = done
      })
      waiting.set(id, { task: { ...task }, promise, resolve })
      order.push(id)
      total++
      return promise
    })

    onChange()
    void drain()
    return Promise.all(promises)
  }

  return {
    add,
    /** How far the current run is: `done` of `total`; zero when idle. */
    progress: () => ({ running, total, done }),
    /** Targets whose last scan in this tab failed, with why. */
    failures: () => [...failed.values()],
    /** A newer deployment synced: this tab's scans write nothing until it reloads. */
    staleBuild: () => staleBuild,
  }
}

export interface FrameRunnerOptions {
  /** Where the frame goes; the admin's document by default. */
  container?: HTMLElement
}

/**
 * Renders a discovery URL in a hidden, inert iframe and waits for its
 * message: from this origin, from this frame, for this scan (C-123). A frame
 * the site forbids (X-Frame-Options / CSP frame-ancestors) is `blocked`.
 */
export function runInFrame(url: string, scanId: string, timeoutMs: number, options: FrameRunnerOptions = {}): Promise<DiscoveryOutcome> {
  return new Promise((resolve) => {
    const frame = document.createElement('iframe')
    frame.setAttribute('aria-hidden', 'true')
    frame.setAttribute('tabindex', '-1')
    frame.setAttribute('title', '')
    frame.dataset.cmsDiscovery = scanId
    Object.assign(frame.style, {
      position: 'fixed',
      left: '-10000px',
      top: '0',
      width: '1280px',
      height: '900px',
      border: '0',
      visibility: 'hidden',
      pointerEvents: 'none',
    })

    let settled = false

    function finish(outcome: DiscoveryOutcome) {
      if (settled) {
        return
      }

      settled = true
      clearTimeout(timer)
      window.removeEventListener('message', onMessage)
      frame.remove()
      resolve(outcome)
    }

    function onMessage(event: MessageEvent) {
      const outcome = discoveryOutcome(event, { origin: window.location.origin, source: frame.contentWindow, scanId })

      if (outcome) {
        finish(outcome)
      }
    }

    frame.addEventListener('load', () => {
      try {
        // A refused frame shows an error page of another origin.
        void frame.contentWindow?.location.href
      } catch {
        finish({ status: 'failed', reason: 'blocked' })
      }
    })

    const timer = setTimeout(() => finish({ status: 'failed', reason: 'timeout' }), timeoutMs)
    window.addEventListener('message', onMessage)
    frame.src = url
    ;(options.container ?? document.body).appendChild(frame)
  })
}

/** Resolves in idle time (or soon, where the browser has no idle callback). */
export function whenIdle(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => resolve(), { timeout: 1000 })
    } else {
      setTimeout(resolve, 50)
    }
  })
}

export interface SettleDeps {
  /** Scans what is not current (the server decides) and answers for each target. */
  ensure(targets: CmsFieldsTarget[]): Promise<DiscoveryResult[]>
  /** The state of every target: `fresh` when its registry is current. */
  state(): Promise<{ target: CmsFieldsTarget, status: string }[]>
  sleep(ms: number): Promise<void>
  now(): number
  /** Throws when the work was cancelled (a closed dialog). */
  check(): void
}

/**
 * Makes the fields of `targets` current for an export, in the agreed order
 * (010c-4, S-6), never in a loop:
 *   - `busy` (another tab scans it): waits up to `busyWaitMs` (the lease of a
 *     scan) until no target is `scanning`, then asks again;
 *   - `changed` / `superseded`: asks again, which scans again when the state is
 *     not fresh;
 *   - at most two rounds; what is still unsure is judged by the state itself;
 *   - `failed` and `stale_build` (this tab runs older code than the synced
 *     schema: reload it) are returned as they are.
 * Returns what is not current: the caller lists it and the person chooses to
 * export without it.
 */
export async function settleDiscovery(
  targets: CmsFieldsTarget[],
  deps: SettleDeps,
  options: { busyWaitMs: number, pollMs: number },
): Promise<DiscoveryResult[]> {
  const UNSURE: readonly DiscoveryResultStatus[] = ['busy', 'changed', 'superseded']
  const id = (target: CmsFieldsTarget) => JSON.stringify(target)
  const latest = new Map<string, DiscoveryResult>()

  for (const result of await deps.ensure(targets)) {
    latest.set(id(result.target), result)
  }

  deps.check()

  for (let round = 0; round < 2; round++) {
    const again = [...latest.values()].filter(result => UNSURE.includes(result.status))

    if (again.length === 0) {
      break
    }

    const busy = new Set(again.filter(result => result.status === 'busy').map(result => id(result.target)))

    if (busy.size > 0) {
      const until = deps.now() + options.busyWaitMs

      while (deps.now() < until) {
        deps.check()

        if (!(await deps.state()).some(item => busy.has(id(item.target)) && item.status === 'scanning')) {
          break
        }

        await deps.sleep(options.pollMs)
      }
    }

    deps.check()

    for (const result of await deps.ensure(again.map(item => item.target))) {
      latest.set(id(result.target), result)
    }

    deps.check()
  }

  const unsure = [...latest.values()].filter(result => UNSURE.includes(result.status))
  const fresh = new Set<string>()

  if (unsure.length > 0) {
    for (const item of await deps.state()) {
      if (item.status === 'fresh') {
        fresh.add(id(item.target))
      }
    }
  }

  return [...latest.values()].filter(result => result.status === 'failed' || result.status === 'stale_build'
    || (unsure.includes(result) && !fresh.has(id(result.target))))
}
