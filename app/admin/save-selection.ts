import { ref } from 'vue'

/**
 * The documents a person chose in one "Save changes to site" question
 * (020-9), by key. Kept as the chosen set, not as the set left out, so a
 * question read again in the same session (a refusal as `changed`, a failed
 * or cut-short request) keeps exactly what the person chose:
 *
 * - only the first reading of a question chooses every ready document;
 * - a document the person left out stays out;
 * - a document that becomes ready only later (new, or unavailable before) is
 *   not chosen for the person;
 * - a document that went on the site is never chosen again in this question.
 *
 * What is chosen is always read against the ready documents of the latest
 * reading: a chosen document that became unavailable is not offered.
 */
export function createSaveSelection() {
  /** Null: the question's first reading has not come yet. */
  const picked = ref<ReadonlySet<string> | null>(null)

  /** A new question: its first reading will choose every ready document. */
  function start() {
    picked.value = null
  }

  /** A reading of the question with these ready documents: the first one chooses them all. */
  function seed(ready: readonly string[]) {
    if (picked.value === null) {
      picked.value = new Set(ready)
    }
  }

  function has(key: string): boolean {
    return picked.value?.has(key) ?? false
  }

  /** Chooses or leaves out these documents (one row, or "Select all" over the ready ones). */
  function set(keys: readonly string[], on: boolean) {
    const next = new Set(picked.value ?? [])

    for (const key of keys) {
      if (on) {
        next.add(key)
      } else {
        next.delete(key)
      }
    }

    picked.value = next
  }

  /** Documents that went on the site: not chosen again in this question. */
  function forget(keys: readonly string[]) {
    if (picked.value !== null && keys.length > 0) {
      set(keys, false)
    }
  }

  return { start, seed, has, set, forget }
}
