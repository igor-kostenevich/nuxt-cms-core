import { ref, shallowRef } from 'vue'

/**
 * The previews a review of changes shows before publishing (020-1): an item
 * goes on the site whole, in every language, so what the person confirms is
 * the preview of each item they saw. This holds them, and is the only source
 * of the markers a publication sends:
 *
 * - while previews load, or after they failed, nothing can be confirmed
 *   (`confirmed` is null) — no marker is ever read silently at publish time;
 * - an answer older than the last request (a reload, a retry) is dropped;
 * - after a publication the previews are spent (`reset`): a refused item
 *   (`changed`) needs a new preview and a new confirmation.
 *
 * Kept apart from the Texts screen so its contract survives the redesign of
 * the review (020-3).
 */

export type ReviewPreviewStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface ReviewPreviewsOptions<Target, Preview> {
  /** Reads the previews of the targets, in any order. */
  load: (targets: Target[]) => Promise<Preview[]>
  /** The key of a target, also of the target a preview is of. */
  key: (target: Target) => string
  targetOf: (preview: Preview) => Target
  markerOf: (preview: Preview) => string | null
}

export function createReviewPreviews<Target, Preview>(options: ReviewPreviewsOptions<Target, Preview>) {
  const previews = shallowRef(new Map<string, Preview>())
  const status = ref<ReviewPreviewStatus>('idle')
  const error = shallowRef<unknown>(null)
  let run = 0

  /** Reads the previews of these targets; the previous ones are gone at once (nothing stale can be confirmed). */
  async function load(targets: Target[]): Promise<void> {
    const mine = ++run
    previews.value = new Map()
    error.value = null
    status.value = 'loading'

    try {
      const list = await options.load(targets)

      if (mine === run) {
        previews.value = new Map(list.map(preview => [options.key(options.targetOf(preview)), preview]))
        status.value = 'ready'
      }
    } catch (cause) {
      if (mine === run) {
        error.value = cause
        status.value = 'error'
      }
    }
  }

  /** Forgets the previews (after a publication, or when the review closes); a late answer is dropped. */
  function reset() {
    run++
    previews.value = new Map()
    error.value = null
    status.value = 'idle'
  }

  /** The current request: `spend` with it forgets the previews only if nothing newer started since. */
  function generation(): number {
    return run
  }

  /**
   * After a publication made with the previews of `since`: they are spent.
   * A review opened or read again meanwhile (a newer generation) is not
   * touched, so a late publication never clears another review's previews.
   */
  function spend(since: number) {
    if (since === run) {
      reset()
    }
  }

  function get(target: Target): Preview | undefined {
    return previews.value.get(options.key(target))
  }

  /**
   * The markers the person saw for exactly these targets, or null when any of
   * them has no loaded preview with a marker: then nothing may be published.
   */
  function confirmed(targets: Target[]): Array<{ target: Target, marker: string }> | null {
    if (status.value !== 'ready' || targets.length === 0) {
      return null
    }

    const result: Array<{ target: Target, marker: string }> = []

    for (const target of targets) {
      const preview = get(target)
      const marker = preview ? options.markerOf(preview) : null

      if (!marker) {
        return null
      }

      result.push({ target, marker })
    }

    return result
  }

  return { previews, status, error, load, reset, generation, spend, get, confirmed }
}
