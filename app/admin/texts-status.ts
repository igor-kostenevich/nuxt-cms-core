import type { CmsTextsDraft } from '../data/repositories/texts-documents.repository'
import type { CmsTextsDocument, CmsTextUnit } from '../data/repositories/texts-screen.repository'
import { countCharacters, hasText, originalOf, plainOf, type TextRow } from './texts-rows'

/**
 * What the Texts screen says about the open document, its counters and its
 * rows (UX polish of 010c, 019). Pure: everything comes from the data the
 * screen already reads; nothing here decides what can be published.
 */

// ── The status of the open document ──────────────────────────────────

export type TextsSaveState = 'saved' | 'saving' | 'error' | 'conflict'

export type TextsDocumentStatus =
  | 'conflict'
  | 'error'
  | 'saving'
  | 'unpublished'
  | 'draft'
  | 'published'
  | 'untranslated'

/**
 * One status next to the title. A save that failed or is in conflict comes
 * first, then a save that runs; then the document as stored:
 *   - `unpublished`: the entry is not on the site (archived, or its draft is
 *     refused as `entry_off_site`, the server's answer);
 *   - `draft`: a draft of this language is stored;
 *   - `published`: no draft, and the language has stored texts — with no
 *     draft they are the published ones (the working state is draft ?? published);
 *   - `untranslated`: a translation with no draft and no stored translation.
 * Null when the data does not say (e.g. a page whose texts are all from code):
 * never "Published" because of a fallback.
 */
export function documentStatus(input: {
  save: TextsSaveState
  document: Pick<CmsTextsDocument, 'kind' | 'archived' | 'draftUpdatedAt' | 'units'> | null
  /** The draft of this document in the drafts list of the language, if listed. */
  draft: Pick<CmsTextsDraft, 'publishReason'> | null
  translating: boolean
}): TextsDocumentStatus | null {
  const { save, document, draft, translating } = input

  if (save !== 'saved') {
    return save
  }

  if (!document) {
    return null
  }

  if (document.kind === 'entry' && (document.archived || draft?.publishReason === 'entry_off_site')) {
    return 'unpublished'
  }

  if (document.draftUpdatedAt) {
    return 'draft'
  }

  const stored = document.units.some(unit => (translating ? unit.translation : unit.original) !== null)

  if (stored) {
    return 'published'
  }

  return translating && document.units.some(unit => unit.counted) ? 'untranslated' : null
}

// ── Counters of the navigation ───────────────────────────────────────

export type TextsNavCounter =
  | { kind: 'none' }
  | { kind: 'loading' }
  | { kind: 'done', translated: number, total: number }
  | { kind: 'count', translated: number, total: number }

/**
 * What a navigation item shows while translating: a check when every text
 * that can be translated is (never for 0 of 0), the exact count otherwise,
 * "…" while a type is counted, nothing when it is not known. The original
 * shows no counters.
 */
export function navCounter(
  translating: boolean,
  counter: { translated: number, total: number } | undefined,
  loading = false,
): TextsNavCounter {
  if (!translating) {
    return { kind: 'none' }
  }

  if (loading) {
    return { kind: 'loading' }
  }

  if (!counter) {
    return { kind: 'none' }
  }

  return counter.total > 0 && counter.translated >= counter.total
    ? { kind: 'done', translated: counter.translated, total: counter.total }
    : { kind: 'count', translated: counter.translated, total: counter.total }
}

// ── Collapsed groups of the navigation ───────────────────────────────

export type TextsNavGroup = 'pages' | 'texts' | 'types'

const GROUPS: readonly TextsNavGroup[] = ['pages', 'texts', 'types']
export const COLLAPSED_GROUPS_KEY = 'cms-admin:texts:collapsed'

/** The groups stored as collapsed; anything unreadable is "all open". */
export function parseCollapsedGroups(raw: string | null): TextsNavGroup[] {
  if (!raw) {
    return []
  }

  try {
    const value: unknown = JSON.parse(raw)
    return Array.isArray(value) ? GROUPS.filter(group => value.includes(group)) : []
  } catch {
    return []
  }
}

/** Reads the stored groups; a browser without storage (or that refuses it) keeps all open. */
export function readCollapsedGroups(storage: Pick<Storage, 'getItem'> | null | undefined): TextsNavGroup[] {
  try {
    return parseCollapsedGroups(storage?.getItem(COLLAPSED_GROUPS_KEY) ?? null)
  } catch {
    return []
  }
}

/** Stores the groups; a failure only means the next visit opens them all. */
export function writeCollapsedGroups(storage: Pick<Storage, 'setItem'> | null | undefined, groups: readonly TextsNavGroup[]) {
  try {
    storage?.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify(GROUPS.filter(group => groups.includes(group))))
  } catch {
    // Storage full or disabled.
  }
}

// ── Context of a row (no Field column) ───────────────────────────────

/**
 * Whether a row shows its name as a small label above the text. The table has
 * no Field column: a name shows only where the text alone may not say what it
 * is — a site text (its context), a text of an entry (Client, Year, Question…),
 * a field with a label from code, a text in a repeated item, an empty
 * original, an original that another row of the document has too. A page text
 * named only by its kind (Heading, Text, Button) shows none.
 */
export function rowNeedsLabel(kind: CmsTextsDocument['kind'], row: TextRow, duplicates: ReadonlySet<string>): boolean {
  if (kind !== 'page') {
    return true
  }

  if (row.meta.label || (row.unit.items?.length ?? 0) > 0 || row.meta.item) {
    return true
  }

  const original = originalOf(row.unit)
  return !hasText(original) || duplicates.has(normalized(original))
}

function normalized(value: CmsTextUnit['original']): string {
  return plainOf(value).trim().replace(/\s+/g, ' ').toLowerCase()
}

/** Originals that more than one row of the document has (compared as plain words). */
export function duplicateOriginals(rows: readonly TextRow[]): Set<string> {
  const seen = new Set<string>()
  const duplicates = new Set<string>()

  for (const row of rows) {
    const original = originalOf(row.unit)

    if (!hasText(original)) {
      continue
    }

    const key = normalized(original)

    if (seen.has(key)) {
      duplicates.add(key)
    }

    seen.add(key)
  }

  return duplicates
}

// ── Review changes ───────────────────────────────────────────────────

/** The tab the dialog opens on: what can be published, else what needs its editor. */
export function initialReviewTab(ready: number, blocked: number): 'ready' | 'blocked' {
  return ready > 0 || blocked === 0 ? 'ready' : 'blocked'
}

// ── Fixes after the author's review of 019 ───────────────────────────

/**
 * A value longer than its field allows (characters as the database counts
 * them; a rich text by its words, without paragraph breaks). The server
 * refuses it whatever happens, so the screen asks to shorten it instead of
 * offering to send the same value again.
 */
export function exceedsLimit(unit: Pick<CmsTextUnit, 'maxLength'>, value: CmsTextUnit['original']): boolean {
  if (unit.maxLength == null) {
    return false
  }

  const text = typeof value === 'string' ? value : plainOf(value).replace(/\n/g, '')
  return countCharacters(text) > unit.maxLength
}

/**
 * The header of a section shows above the first row of it that is shown: a
 * filter (Untranslated only) that hides the first row keeps the header over
 * the rows left; a section with no row left has none.
 */
export function withSectionStarts(rows: readonly TextRow[]): TextRow[] {
  return rows.map((row, index) => {
    const previous = rows[index - 1]
    const sectionStart = row.meta.section && row.meta.section !== previous?.meta.section ? row.meta.section : null
    return sectionStart === row.sectionStart ? row : { ...row, sectionStart }
  })
}

/**
 * Refusals of Discard that do not pass by themselves: the draft has changes
 * from an editor, the entry has no published version to go back to, the
 * schema is not this build's. "Revert to published" is not offered for them
 * (the server's answer in the drafts list; it still checks every Discard).
 */
const LASTING_DISCARD_REFUSALS = new Set(['other_changes', 'entry_initial_draft', 'schema', 'permission', 'not_found'])

export function discardRefused(draft: Pick<CmsTextsDraft, 'discardReason'> | null | undefined): boolean {
  return Boolean(draft?.discardReason && LASTING_DISCARD_REFUSALS.has(draft.discardReason))
}
