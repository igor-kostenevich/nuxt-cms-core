import { reactive } from 'vue'
import type { CmsTextValue } from '../data/repositories/texts-documents.repository'
import { stableStringify } from '../primitives/paths'

/**
 * Autosave of the Texts screen (010c-3, F7 / F8): one state per text, keyed
 * by language, document and address, so switching the language, the document
 * or the search never drops a pending change.
 *
 *   - A change is saved after a pause in typing (`debounceMs`) or at once on
 *     `flush` (blur). Writes of one text run in order; while one is in flight
 *     the next waits, and an answer never overwrites what was typed after it.
 *   - Every write sends `expected`: the last value the server confirmed. A
 *     text changed elsewhere meanwhile is a conflict: nothing is written, the
 *     text keeps what was typed and shows the server's value
 *     (`conflict` → `accept` or `overwrite`).
 *   - `overwrite` writes over exactly the server value the editor saw and
 *     confirmed (the one shown by the conflict), so a still newer change of
 *     another editor is a new conflict, never silently lost.
 *   - A write that failed may still have landed (a lost answer). The next
 *     write of that text first reads the server: a value already there is
 *     confirmed (nothing is written twice), another editor's change is a
 *     conflict, and a text typed back to the old value is written again if
 *     the lost write did land (the screen never claims "saved" over a server
 *     that differs).
 *   - `settle` flushes everything and reports what is not saved (failed or in
 *     conflict): Publish stops on it.
 */

export type TextSaveStatus = 'saved' | 'pending' | 'saving' | 'error' | 'conflict'

export interface TextSaveState {
  status: TextSaveStatus
  /** What the field shows: the last typed value. */
  local: CmsTextValue
  /** The last value the server confirmed (the `expected` of the next write). */
  confirmed: CmsTextValue
  /** The server's value on a conflict. */
  server: CmsTextValue
  error: unknown
  /** The value of a write that failed: it may have landed (a lost answer); settled by the next write. */
  uncertain: { value: CmsTextValue } | null
}

export type TextWriteResult = { ok: true } | { conflict: true }

export interface TextsAutosaveOptions<C> {
  /** Writes one text; `expected` is the confirmed value. Throws on failure. */
  write(context: C, value: CmsTextValue, expected: CmsTextValue): Promise<TextWriteResult>
  /** The server's current value of a text (after a conflict, before an overwrite). */
  read(context: C): Promise<CmsTextValue>
  /** Called after a text is confirmed by the server, with its new value. */
  onSaved?(context: C, value: CmsTextValue): void
  debounceMs?: number
}

function same(a: CmsTextValue, b: CmsTextValue): boolean {
  return stableStringify(a ?? null) === stableStringify(b ?? null)
}

export function createTextsAutosave<C>(options: TextsAutosaveOptions<C>) {
  const states = reactive(new Map<string, TextSaveState>())
  const contexts = new Map<string, C>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const running = new Map<string, Promise<void>>()
  const debounceMs = options.debounceMs ?? 800

  function state(key: string): TextSaveState | undefined {
    return states.get(key)
  }

  /** The value a field shows: what was typed, else the stored one. */
  function valueOf(key: string, stored: CmsTextValue): CmsTextValue {
    const current = states.get(key)
    return current ? current.local : stored
  }

  function ensure(key: string, context: C, stored: CmsTextValue): TextSaveState {
    let current = states.get(key)

    if (!current) {
      states.set(key, { status: 'saved', local: stored, confirmed: stored, server: null, error: null, uncertain: null })
      current = states.get(key)!
    }

    contexts.set(key, context)
    return current
  }

  /** A change typed in a field; `stored` is what the screen read (the first `expected`). */
  function change(key: string, context: C, stored: CmsTextValue, value: CmsTextValue) {
    const current = ensure(key, context, stored)
    current.local = value

    if (current.status === 'conflict') {
      // Resolved by accept / overwrite, never by typing on.
      return
    }

    // Typed back to the confirmed value: nothing to write, unless a failed write may have landed.
    current.status = same(value, current.confirmed) && !running.has(key) && !current.uncertain ? 'saved' : 'pending'
    clearTimeout(timers.get(key))
    timers.set(key, setTimeout(() => void flush(key), debounceMs))
  }

  /** Saves a text now (blur, Retry); resolves when it is confirmed or failed. */
  function flush(key: string): Promise<void> {
    clearTimeout(timers.get(key))
    timers.delete(key)

    const previous = running.get(key)

    if (previous) {
      // In order: after the write in flight, the latest value.
      const next = previous.then(() => flush(key))
      return next
    }

    const current = states.get(key)
    const context = contexts.get(key)

    if (!current || context === undefined || current.status === 'conflict') {
      return Promise.resolve()
    }

    if (same(current.local, current.confirmed) && !current.uncertain) {
      if (current.status !== 'error') {
        current.status = 'saved'
      }

      return Promise.resolve()
    }

    current.status = 'saving'

    const task = (async () => {
      let sent = current.local

      try {
        if (current.uncertain) {
          // A write failed earlier and may have landed: look before writing.
          const attempted = current.uncertain.value
          const server = await options.read(context)

          if (same(server, attempted)) {
            current.confirmed = attempted
            options.onSaved?.(context, attempted)
          } else if (!same(server, current.confirmed)) {
            // Someone else changed it: the editor decides.
            current.uncertain = null
            current.server = server
            current.status = 'conflict'
            return
          }

          current.uncertain = null
          sent = current.local

          if (same(sent, current.confirmed)) {
            current.error = null
            current.status = 'saved'
            return
          }
        }

        const result = await options.write(context, sent, current.confirmed)

        if ('conflict' in result) {
          // The server's value is read to show it: if that fails, the text stays an
          // error (Retry writes again and meets the conflict again), never a conflict
          // that shows a value the server does not have.
          current.server = await options.read(context)
          current.status = 'conflict'
          return
        }

        current.confirmed = sent
        current.error = null
        options.onSaved?.(context, sent)
        // Typed on while it was saving: the newer value goes next.
        current.status = same(current.local, sent) ? 'saved' : 'pending'
      } catch (cause) {
        if (!current.uncertain) {
          current.uncertain = { value: sent }
        }

        current.status = 'error'
        current.error = cause
      }
    })()

    const done = task.finally(() => {
      running.delete(key)
    })
    running.set(key, done)

    return done.then(() => {
      const after = states.get(key)

      if (after?.status === 'pending' && !timers.has(key)) {
        return flush(key)
      }
    })
  }

  /** After a conflict: take the server's value, drop what was typed. */
  function accept(key: string) {
    const current = states.get(key)

    if (current?.status !== 'conflict') {
      return
    }

    current.local = current.server
    current.confirmed = current.server
    current.uncertain = null
    current.status = 'saved'
  }

  /**
   * After a conflict: write what was typed over the server's value the editor
   * saw. The write expects exactly that value, so a newer change by someone
   * else since then is another conflict (shown again, never lost).
   */
  async function overwrite(key: string): Promise<void> {
    const current = states.get(key)
    const context = contexts.get(key)

    if (current?.status !== 'conflict' || context === undefined) {
      return
    }

    current.confirmed = current.server
    current.status = 'pending'
    await flush(key)
  }

  /** Forgets saved texts (a reload of the document shows the server's values). */
  function forgetSaved(prefix: string) {
    for (const [key, current] of states) {
      if (key.startsWith(prefix) && current.status === 'saved' && !running.has(key)) {
        states.delete(key)
        contexts.delete(key)
      }
    }
  }

  /** Texts not saved: failed or in conflict (pending ones are flushed first by `settle`). */
  function unsaved(): string[] {
    return [...states].filter(([, current]) => current.status !== 'saved').map(([key]) => key)
  }

  /** Flushes every text and waits; the keys that are still not saved. */
  async function settle(): Promise<string[]> {
    const keys = [...states.keys()].filter(key => states.get(key)?.status === 'pending' || running.has(key))
    await Promise.all(keys.map(key => flush(key)))
    await Promise.all([...running.values()])
    return unsaved()
  }

  /** Whether anything is waiting, saving or not saved: a reason to warn before leaving. */
  function dirty(): boolean {
    return [...states.values()].some(current => current.status !== 'saved')
  }

  return { states, state, valueOf, change, flush, accept, overwrite, settle, unsaved, dirty, forgetSaved }
}

export type TextsAutosave<C> = ReturnType<typeof createTextsAutosave<C>>
