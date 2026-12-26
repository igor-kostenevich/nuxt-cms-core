/**
 * The maintenance flag as the gate sees it (025, C-140): a cache per server
 * process, no polling, no shared store.
 *
 * - A value younger than `freshMs` (10 s) is used as it is.
 * - Older, or none yet: a request reads it again and waits for the answer.
 *   Requests that come meanwhile wait for the same read (single flight).
 * - The read fails or times out: the last value still counts while it is no
 *   older than `reserveMs` (60 s) since it was read; without one the site is
 *   open (fail-open). A backend outage never closes an open site.
 * - After a failure the next read waits `freshMs` too, so an outage does not
 *   add the timeout to every request; meanwhile the same rule answers.
 */

export interface MaintenanceFlagOptions {
  /** Reads the stored flag; rejects on any failure. Must honour the signal. */
  read: (signal: AbortSignal) => Promise<boolean>
  now?: () => number
  freshMs?: number
  reserveMs?: number
  timeoutMs?: number
  /** Called at most once per `warnEveryMs` when a read fails. */
  warn?: (message: string) => void
  warnEveryMs?: number
}

export interface MaintenanceFlag {
  /** True when the site is closed for visitors. Never rejects. */
  get: () => Promise<boolean>
}

export const MAINTENANCE_FLAG_FRESH_MS = 10_000
export const MAINTENANCE_FLAG_RESERVE_MS = 60_000
export const MAINTENANCE_FLAG_TIMEOUT_MS = 1_500

export function createMaintenanceFlag(options: MaintenanceFlagOptions): MaintenanceFlag {
  const now = options.now ?? Date.now
  const freshMs = options.freshMs ?? MAINTENANCE_FLAG_FRESH_MS
  const reserveMs = options.reserveMs ?? MAINTENANCE_FLAG_RESERVE_MS
  const timeoutMs = options.timeoutMs ?? MAINTENANCE_FLAG_TIMEOUT_MS
  const warnEveryMs = options.warnEveryMs ?? 60_000

  let last: { value: boolean, readAt: number } | null = null
  let inflight: Promise<boolean> | null = null
  let failedAt = -Infinity
  let warnedAt = -Infinity

  function warn(cause: unknown) {
    const at = now()

    if (options.warn && at - warnedAt >= warnEveryMs) {
      warnedAt = at
      const reason = cause instanceof Error ? cause.message : 'unknown error'
      options.warn(`the maintenance flag could not be read (${reason}); the gate uses the last value read within ${reserveMs / 1000} s, else keeps the site open.`)
    }
  }

  async function readFresh(): Promise<boolean> {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined

    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new Error(`no answer within ${timeoutMs} ms`))
        }, timeoutMs)
      })
      const value = await Promise.race([options.read(controller.signal), timeout])

      last = { value, readAt: now() }
      return value
    } catch (cause) {
      warn(cause)
      failedAt = now()
      return fallback()
    } finally {
      clearTimeout(timer)
    }
  }

  /** The last value while it is within the reserve, else open. */
  function fallback(): boolean {
    return last !== null && now() - last.readAt <= reserveMs ? last.value : false
  }

  function get(): Promise<boolean> {
    if (last && now() - last.readAt < freshMs) {
      return Promise.resolve(last.value)
    }

    if (now() - failedAt < freshMs) {
      return Promise.resolve(fallback())
    }

    inflight ??= readFresh().finally(() => {
      inflight = null
    })

    return inflight
  }

  return { get }
}
