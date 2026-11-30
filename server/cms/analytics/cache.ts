/**
 * Per-instance cache of the analytics reports (013). Best effort: a cold start
 * or another serverless instance just asks Google again (quota allows it).
 *
 * - Keyed by the actual dates (`from|to`): a preset and a custom range with
 *   the same dates share one report. At most `maxEntries` ranges, least
 *   recently used dropped first. Fresh for `ttlMs`.
 * - One request per range at a time (in-flight shared).
 * - After a provider failure the whole provider cools down (`cooldownFor`):
 *   another range does not ask Google again meanwhile. A failure of one
 *   request only (`cooldownFor` 0) blocks nothing.
 * - Fallback (`stale`): the last report of exactly that range, a complete one
 *   preferred over an incomplete; for a preset (`group`) also the last report
 *   of that preset, whatever day it was made — the value carries its own dates.
 *   A custom range never gets another range's report.
 */

interface Stored<T> {
  value: T
  fetchedAt: number
}

interface Entry<T> {
  latest: Stored<T>
  complete?: Stored<T>
}

export type CacheResult<T> =
  | { kind: 'fresh', value: T, fetchedAt: number }
  | { kind: 'stale', value: T, fetchedAt: number, error: unknown }
  | { kind: 'error', error: unknown }

export interface ReportCacheOptions<T> {
  ttlMs: number
  maxEntries?: number
  now?: () => number
  /** An incomplete report is shown while fresh but never replaces a complete one as fallback. */
  isComplete?: (value: T) => boolean
  /** How long the provider rests after this error, ms; 0 for a failure of this request only. */
  cooldownFor: (error: unknown) => number
}

export function createReportCache<T>(options: ReportCacheOptions<T>) {
  const maxEntries = options.maxEntries ?? 20
  const now = options.now ?? Date.now
  const entries = new Map<string, Entry<T>>()
  const groups = new Map<string, Stored<T>>()
  const inFlight = new Map<string, Promise<T>>()
  let cooldown: { until: number, error: unknown } | null = null

  function touch(key: string, entry: Entry<T>) {
    entries.delete(key)
    entries.set(key, entry)

    while (entries.size > maxEntries) {
      entries.delete(entries.keys().next().value as string)
    }
  }

  function fallback(key: string, group: string | undefined, error: unknown): CacheResult<T> {
    const entry = entries.get(key)
    const last = entry?.complete ?? entry?.latest ?? (group ? groups.get(group) : undefined)
    return last ? { kind: 'stale', value: last.value, fetchedAt: last.fetchedAt, error } : { kind: 'error', error }
  }

  function store(key: string, value: T) {
    const stored = { value, fetchedAt: now() }
    const complete = options.isComplete?.(value) ?? true
    touch(key, { latest: stored, complete: complete ? stored : entries.get(key)?.complete })
  }

  /** The preset's own fallback: its last complete report (an incomplete one only until then). */
  function remember(group: string, key: string) {
    const entry = entries.get(key)

    if (entry && (entry.complete === entry.latest || !groups.has(group))) {
      groups.set(group, entry.latest)
    }
  }

  async function get(key: string, load: () => Promise<T>, group?: string): Promise<CacheResult<T>> {
    const entry = entries.get(key)

    if (entry && now() - entry.latest.fetchedAt < options.ttlMs) {
      touch(key, entry)

      if (group) {
        remember(group, key)
      }

      return { kind: 'fresh', value: entry.latest.value, fetchedAt: entry.latest.fetchedAt }
    }

    if (cooldown && now() < cooldown.until) {
      return fallback(key, group, cooldown.error)
    }

    let promise = inFlight.get(key)

    if (!promise) {
      promise = load()
      inFlight.set(key, promise)
      const current = promise
      current.then(
        (value) => {
          store(key, value)
          cooldown = null
        },
        (error: unknown) => {
          const rest = options.cooldownFor(error)

          if (rest > 0) {
            cooldown = { until: now() + rest, error }
          }
        },
      ).finally(() => {
        if (inFlight.get(key) === current) {
          inFlight.delete(key)
        }
      })
    }

    try {
      const value = await promise

      // Whoever started the request, each preset waiting on it keeps it as its fallback.
      if (group) {
        remember(group, key)
      }

      return { kind: 'fresh', value, fetchedAt: entries.get(key)?.latest.fetchedAt ?? now() }
    }
    catch (error) {
      return fallback(key, group, error)
    }
  }

  return { get, size: () => entries.size }
}
