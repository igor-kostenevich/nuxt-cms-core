import type { CmsReadinessDocument, CmsReadinessSlice } from '../data/repositories/languages.repository'

/**
 * Readiness of a hidden language (020-5): is everything the site shows
 * translated in it *on the site* (what the activation checks), and what is
 * missing. Read a slice at a time (each slice warms the memo the activation
 * reads); the slices are one reading only when every one carries the same
 * marker — otherwise the site changed under the reading (a document added,
 * published, archived, deleted) and it is read again. Pure, apart from the
 * reader it is given. The activation checks again on the server.
 */

export interface ReadinessSummary {
  /** Documents checked. */
  documents: number
  /** Texts that need a translation, and of them translated on the site. */
  total: number
  translated: number
  /** Missing on the site, in how many documents. */
  missing: number
  /** Of the missing ones, translated in the drafts (by address): they need "Save to site". */
  drafted: number
  /** Documents with something missing on the site, in the order of the check. */
  incomplete: CmsReadinessDocument[]
  /** Nothing missing on the site: the activation can pass. */
  ready: boolean
}

export function summarizeReadiness(documents: readonly CmsReadinessDocument[]): ReadinessSummary {
  const incomplete = documents.filter(document => document.translated < document.total)
  const total = documents.reduce((sum, document) => sum + document.total, 0)
  const translated = documents.reduce((sum, document) => sum + Math.min(document.translated, document.total), 0)

  return {
    documents: documents.length,
    total,
    translated,
    missing: total - translated,
    drafted: incomplete.reduce((sum, document) => sum + Math.min(document.drafted, document.total - document.translated), 0),
    incomplete,
    ready: incomplete.length === 0,
  }
}

/** The site kept changing while it was read: every attempt saw two states. */
export class ReadinessChangedError extends Error {}

export type ReadSlice = (after: { rank: number, id: string } | null) => Promise<CmsReadinessSlice>

/**
 * Reads every slice by its cursor. A slice whose marker differs from the
 * first one's starts the reading again (up to `attempts` times); a slice
 * shorter than `size` is the last. Aborting stops between slices.
 */
export async function scanReadiness(
  read: ReadSlice,
  options: { size: number, attempts?: number, signal?: AbortSignal, onProgress?: (done: number, total: number) => void },
): Promise<ReadinessSummary> {
  const attempts = options.attempts ?? 3

  for (let attempt = 0; attempt < attempts; attempt++) {
    const documents: CmsReadinessDocument[] = []
    let marker: string | null = null
    let after: { rank: number, id: string } | null = null
    let consistent = true

    for (;;) {
      if (options.signal?.aborted) {
        throw new DOMException('The readiness check was stopped', 'AbortError')
      }

      const slice = await read(after)

      if (marker === null) {
        marker = slice.marker
      } else if (slice.marker !== marker) {
        consistent = false
        break
      }

      documents.push(...slice.documents)
      options.onProgress?.(documents.length, slice.totalCount)

      const last = slice.documents.at(-1)

      if (!last || slice.documents.length < options.size) {
        break
      }

      after = { rank: last.rank, id: last.id }
    }

    if (consistent) {
      return summarizeReadiness(documents)
    }
  }

  throw new ReadinessChangedError('The site changed while its readiness was read')
}
