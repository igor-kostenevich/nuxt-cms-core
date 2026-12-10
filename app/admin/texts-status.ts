import type { CmsItemDraft, CmsItemPreview, CmsItemTarget } from '../data/repositories/items.repository'
import type { CmsTextsDocument, CmsTextUnit } from '../data/repositories/texts-screen.repository'
import { countCharacters, hasText, originalOf, plainOf, type TextRow } from './texts-rows'

/**
 * What the Texts screen says about the open document, its counters and its
 * rows (UX polish of 010c, 019). Pure: everything comes from the data the
 * screen already reads; nothing here decides what can be published.
 */

// ── The key of an item ───────────────────────────────────────────────

/**
 * The one key of an item, for every map of items (Texts, CSV Review, their
 * previews, autosave): the same whatever the order of the keys of its target
 * (the server answers with targets as jsonb, which reorders them) and the
 * case of an entry id. An entry is its id alone: ids are unique across types.
 */
export function itemTargetKey(target: CmsItemTarget): string {
  return 'page' in target ? `page:${target.page}` : 'texts' in target ? `texts:${target.texts}` : `entry:${target.entry.toLowerCase()}`
}

// ── The status of the open item (020-3) ──────────────────────────────

export type TextsSaveState = 'saved' | 'saving' | 'error' | 'conflict'

export type TextsItemStatus =
  | 'conflict'
  | 'error'
  | 'saving'
  | 'offSite'
  | 'changes'
  | 'live'

/**
 * One status next to the title, of the item as a whole (every language, not
 * the one shown, 020-3). A save that failed or is in conflict comes first,
 * then a save that runs; then the item:
 *   - `offSite`: an entry that is not on the site (taken off, or never
 *     published in its original);
 *   - `changes`: a draft in any language (the list of items with changes, or
 *     the draft of the language on screen while that list is not known);
 *   - `live`: on the site, no draft.
 * Null while it is not known (no document, or the list of changes not read
 * yet and no draft on screen): never "On the site" by a guess. How much is
 * translated is not a status: the counters say it.
 */
export function itemStatus(input: {
  save: TextsSaveState
  document: Pick<CmsTextsDocument, 'kind' | 'archived' | 'draftUpdatedAt'> | null
  /** The item in the list of changes, null when it has none there. */
  item: Pick<CmsItemDraft, 'live'> | null
  /** The list of changes is the latest answer. */
  known: boolean
}): TextsItemStatus | null {
  const { save, document, item, known } = input

  if (save !== 'saved') {
    return save
  }

  if (!document) {
    return null
  }

  if (document.kind === 'entry' && (document.archived || item?.live === false)) {
    return 'offSite'
  }

  if (item || document.draftUpdatedAt) {
    return 'changes'
  }

  return known ? 'live' : null
}

// ── Save to site (020-3) ─────────────────────────────────────────────

/**
 * Why the Texts screen cannot save an item on the site, by its preview, in
 * the order a person can act on it:
 *   - `not_found`: gone; `no_draft`: nothing left to save;
 *   - `not_live`: an entry not on the site — its changes stay in the draft,
 *     it is published in its editor;
 *   - `open_in_editor`: someone has it open in an editor (Content Lock);
 *   - `schema`: the schema of this build is not the server's;
 *   - `other_changes`: a draft in some language changes more than texts —
 *     published in the editor;
 *   - `incomplete`: the changes add untranslated texts (the gaps say where).
 * Null: it can go (the server checks again).
 */
export type TextsItemBlock = 'not_found' | 'no_draft' | ItemCommonBlock | 'incomplete'

/**
 * The reasons an item cannot go on the site from the Texts screen or from a
 * CSV import alike (020-3, 020-6), in this order. Each adds its own after:
 * Texts `no_draft` and `incomplete`, an import its forecast of the gaps the
 * file fills. Null: none of them.
 */
export type ItemCommonBlock = 'not_found' | 'not_live' | 'open_in_editor' | 'schema' | 'other_changes'

export function itemCommonBlock(preview: CmsItemPreview): ItemCommonBlock | null {
  if (!preview.marker || preview.blocked === 'not_found') {
    return 'not_found'
  }

  if (preview.kind === 'entry' && !preview.live) {
    return 'not_live'
  }

  if (preview.openInEditor) {
    return 'open_in_editor'
  }

  if (preview.blocked === 'schema') {
    return 'schema'
  }

  if (preview.locales.some(language => language.otherChanges)) {
    return 'other_changes'
  }

  return null
}

export function itemBlock(preview: CmsItemPreview): TextsItemBlock | null {
  // Gone comes first (`itemCommonBlock`), then nothing left to save.
  if (preview.marker && preview.blocked === 'no_draft') {
    return 'no_draft'
  }

  const common = itemCommonBlock(preview)

  if (common) {
    return common
  }

  if (preview.blocked === 'incomplete' || preview.gaps.some(gap => gap.count > 0)) {
    return 'incomplete'
  }

  return null
}

export interface SaveSummary {
  /** Items that go on the site. */
  ready: CmsItemPreview[]
  /** Items that stay in their drafts, with why. */
  blocked: Array<{ preview: CmsItemPreview, block: TextsItemBlock }>
  /** Texts and values the ready items change, over every language. */
  changes: number
  /** The languages whose drafts go on the site, in the order of the site. */
  locales: string[]
  /** Some of what goes is someone else's work. */
  others: boolean
}

/** What "Save changes to site" would do with these previews: the numbers its confirmation shows. */
export function saveSummary(previews: readonly CmsItemPreview[], order: readonly string[] = []): SaveSummary {
  const ready: CmsItemPreview[] = []
  const blocked: SaveSummary['blocked'] = []

  for (const preview of previews) {
    const block = itemBlock(preview)

    if (block) {
      blocked.push({ preview, block })
    } else {
      ready.push(preview)
    }
  }

  const drafted = ready.flatMap(preview => preview.locales.filter(language => language.draftUpdatedAt))
  const locales = [...new Set(drafted.map(language => language.locale))]
    .sort((a, b) => rank(order, a) - rank(order, b) || a.localeCompare(b))

  return {
    ready,
    blocked,
    changes: drafted.reduce((sum, language) => sum + (language.changes ?? 0), 0),
    locales,
    others: drafted.some(language => !language.draftMine),
  }
}

function rank(order: readonly string[], code: string): number {
  const index = order.indexOf(code)
  return index === -1 ? order.length : index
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
