import type { CmsRichTextValue } from '../../types/primitives'
import type { CmsTextsTarget, CmsTextValue } from '../../data/repositories/texts-documents.repository'
import { isRichTextDoc } from '../../primitives/rich-text'
import { countCharacters } from '../texts-rows'
import { readCsv } from './csv'
import { htmlToRichText, richTextToHtml } from './html'

/**
 * A translation file (010c-4, C-124): `id,context,original,<locale>`, one
 * translation language per file.
 *   id: `page:<key>:<address>` · `text:<key>` · `entry:<type>:<uuid>:<address>`
 * Rich text is HTML of the subset (html.ts). Reading checks the form of the
 * file and of each row; the server decides the rest (Review, Apply).
 *
 * The four columns are found by their names, in any order. Other columns
 * (Notes, an empty one) are ignored with a warning; a duplicated, missing or
 * ambiguous column (two translation languages) makes the file unreadable.
 * Problems are codes with parameters (`cms.texts.file.problems.<code>`), worded
 * by the admin's translations, never as English text.
 */

/** Limits of a file (010c-4, starting values; see the implementation record). */
export const FILE_LIMITS = {
  bytes: 10 * 1024 * 1024,
  rows: 50_000,
  /** A rich text cell, UTF-8. */
  richBytes: 64 * 1024,
  text: 2000,
}

export function formatId(target: CmsTextsTarget, address: string): string {
  if ('page' in target) {
    return `page:${target.page}:${address}`
  }

  return 'texts' in target ? `text:${address}` : `entry:${target.type}:${target.entry}:${address}`
}

const ADDRESS = /^[\w-]+(?:\.[\w-]+)*$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function parseId(id: string): { target: CmsTextsTarget, address: string } | null {
  const parts = id.trim().split(':')

  if (parts[0] === 'page' && parts.length === 3 && /^[a-z0-9][a-z0-9-]*$/.test(parts[1]!) && ADDRESS.test(parts[2]!)) {
    return { target: { page: parts[1]! }, address: parts[2]! }
  }

  if (parts[0] === 'text' && parts.length === 2 && ADDRESS.test(parts[1]!)) {
    return { target: { texts: parts[1]!.split('.')[0]! }, address: parts[1]! }
  }

  if (parts[0] === 'entry' && parts.length === 4 && /^[a-z][a-z0-9-]*$/.test(parts[1]!) && UUID.test(parts[2]!) && ADDRESS.test(parts[3]!)) {
    return { target: { entry: parts[2]!.toLowerCase(), type: parts[1]! }, address: parts[3]! }
  }

  return null
}

/** A cell of a value: a string as is, a rich text document as HTML. */
export function cellOf(value: CmsTextValue | undefined): string {
  if (typeof value === 'string') {
    return value
  }

  return isRichTextDoc(value) ? richTextToHtml(value as CmsRichTextValue) : ''
}

/** How a text is written: a plain string or a rich text document (the field's kind, from the server). */
export type Leaf = 'text' | 'rich'

/** A row of the file as it stands: cells are strings, nothing is read as HTML yet. */
export interface RawRow {
  /** Line of the file (1-based, the header is line 1). */
  line: number
  id: string
  target: CmsTextsTarget
  address: string
  /** For the person reading the file; not read on import. */
  context: string
  originalCell: string
  valueCell: string
}

/** A problem of a file or a row: a code of `cms.texts.file.problems` and its parameters. */
export interface ImportProblem {
  line: number
  id: string | null
  code: string
  params?: Record<string, string | number>
}

export interface ReadFile {
  locale: string | null
  rows: RawRow[]
  problems: ImportProblem[]
  /** Not a problem of a row: columns that were left out. */
  warnings: ImportProblem[]
}

/** A row read as the kind of its field: strings for a text, documents for a rich text. */
export interface TypedRow extends RawRow {
  leaf: Leaf
  original: CmsTextValue
  /** The translation; null when the cell is empty (skipped, never deletes). */
  value: CmsTextValue
}

/**
 * Reads a file: its language from the header, its rows as cells, and what is
 * wrong with them (a row with a problem is not imported; the others are).
 * Nothing is read as HTML here: the kind of a field comes from the server
 * (`typeRow`), never from what a cell looks like.
 * `languages`: codes of the translation languages of the site.
 */
export function readTranslationFile(text: string, languages: readonly string[]): ReadFile {
  const warnings: ImportProblem[] = []
  const unreadable = (problem: Omit<ImportProblem, 'id'>, locale: string | null = null): ReadFile =>
    ({ locale, rows: [], problems: [{ ...problem, id: null }], warnings })

  if (new TextEncoder().encode(text).length > FILE_LIMITS.bytes) {
    return unreadable({ line: 0, code: 'fileTooLarge' })
  }

  const table = readCsv(text)
  const columns = readHeader(table.header, languages)

  if ('problem' in columns) {
    return unreadable({ line: 1, ...columns.problem })
  }

  if (table.rows.length > FILE_LIMITS.rows) {
    return unreadable({ line: 0, code: 'tooManyRows', params: { max: FILE_LIMITS.rows } }, columns.locale)
  }

  if (columns.ignored.length > 0) {
    warnings.push({ line: 1, id: null, code: 'ignoredColumns', params: { count: columns.ignored.length, names: columns.ignored.join(', ') } })
  }

  const problems: ImportProblem[] = table.errors.map(error => ({ line: error.line, id: null, code: 'csv', params: { type: error.code } }))
  const seen = new Map<string, number>()
  const rows: RawRow[] = []
  const needed = Math.max(columns.id, columns.context, columns.original, columns.value) + 1
  let wider = 0

  for (const { line, cells } of table.rows) {
    if (cells.length < needed) {
      problems.push({ line, id: cells[columns.id] ?? null, code: 'columns', params: { count: cells.length, expected: needed } })
      continue
    }

    if (cells.length > table.header.length && cells.slice(table.header.length).some(cell => cell.trim() !== '')) {
      wider++
    }

    const id = cells[columns.id] ?? ''
    const parsed = parseId(id)

    if (!parsed) {
      problems.push({ line, id, code: 'unknownId' })
      continue
    }

    if (seen.has(id)) {
      problems.push({ line, id, code: 'duplicateId', params: { line: seen.get(id)! } })
      continue
    }

    seen.set(id, line)
    rows.push({
      line, id, target: parsed.target, address: parsed.address,
      context: cells[columns.context] ?? '', originalCell: cells[columns.original] ?? '', valueCell: cells[columns.value] ?? '',
    })
  }

  if (wider > 0) {
    warnings.push({ line: 0, id: null, code: 'extraCells', params: { count: wider } })
  }

  return { locale: columns.locale, rows, problems, warnings }
}

interface Columns {
  id: number
  context: number
  original: number
  /** The translation column, and its language as the site names it. */
  value: number
  locale: string
  /** Names of the columns that are left out. */
  ignored: string[]
}

/**
 * The columns of a file by their names (case does not matter): `id`,
 * `context`, `original`, and exactly one column named for a translation
 * language of the site (`en-GB`, `pt-BR`: the code as the site writes it).
 * Duplicates of those, a missing one, or two languages are refused; any other
 * column is ignored.
 */
function readHeader(header: readonly string[], languages: readonly string[]): Columns | { problem: Omit<ImportProblem, 'id' | 'line'> } {
  const byLower = new Map(languages.map(code => [code.toLowerCase(), code]))
  const named = header.map(name => name.trim().toLowerCase())
  const positions = (wanted: string) => named.flatMap((name, index) => (name === wanted ? [index] : []))
  const required = ['id', 'context', 'original'] as const

  for (const name of required) {
    if (positions(name).length > 1) {
      return { problem: { code: 'duplicateColumn', params: { name } } }
    }

    if (positions(name).length === 0) {
      return { problem: { code: 'missingColumn', params: { name } } }
    }
  }

  const taken = new Set<number>(required.flatMap(name => positions(name)))
  const languageColumns = named.flatMap((name, index) => (!taken.has(index) && byLower.has(name) ? [index] : []))

  if (languageColumns.length > 1) {
    return { problem: { code: 'twoLanguages', params: { names: languageColumns.map(index => header[index]!).join(', ') } } }
  }

  if (languageColumns.length === 0) {
    // One more column that is not a language of the site: say which, as before.
    const others = named.flatMap((name, index) => (!taken.has(index) && name !== '' ? [index] : []))
    return others.length === 1
      ? { problem: { code: 'notTranslationLanguage', params: { code: header[others[0]!]! } } }
      : { problem: { code: 'missingLanguageColumn' } }
  }

  const value = languageColumns[0]!
  taken.add(value)

  return {
    id: positions('id')[0]!,
    context: positions('context')[0]!,
    original: positions('original')[0]!,
    value,
    locale: byLower.get(named[value]!)!,
    ignored: header.flatMap((name, index) => (!taken.has(index) ? [name.trim() || `#${index + 1}`] : [])),
  }
}

function htmlValue(cell: string, what: 'original' | 'translation'): { doc: CmsTextValue } | { code: string, params: Record<string, string | number> } {
  if (new TextEncoder().encode(cell).length > FILE_LIMITS.richBytes) {
    return { code: 'richTooLarge', params: { what } }
  }

  const result = htmlToRichText(cell)
  return 'error' in result ? { code: `html.${result.error.code}`, params: { what, ...result.error.params } } : { doc: result.doc }
}

/**
 * A row read as the kind of its field (`leaf`, from the server): a text
 * stays a string whatever it contains (`<`, `&`, tags, examples of HTML); a
 * rich text is read through the HTML parser, plain text in it being one
 * paragraph. An error is a problem of the row, never a fallback to the other
 * kind. What the field was when the file was made is not guessed from the
 * cells (a plain text may hold any HTML): an original that no longer matches
 * is the server's `original_changed`, and a kind that changed between Review
 * and Apply is the server's `kind_changed`.
 */
export function typeRow(raw: RawRow, leaf: Leaf): TypedRow | ImportProblem {
  const empty = raw.valueCell.trim() === ''
  const base = { ...raw, leaf }

  if (leaf === 'text') {
    // Characters as the database counts them (code points: an emoji is one), not UTF-16 units.
    if (!empty && countCharacters(raw.valueCell) > FILE_LIMITS.text) {
      return { line: raw.line, id: raw.id, code: 'translationTooLong', params: { max: FILE_LIMITS.text } }
    }

    return { ...base, original: raw.originalCell, value: empty ? null : raw.valueCell }
  }

  // An empty cell is never written: its original is not read.
  if (empty) {
    return { ...base, original: raw.originalCell, value: null }
  }

  const original = htmlValue(raw.originalCell, 'original')

  if ('code' in original) {
    return { line: raw.line, id: raw.id, ...original }
  }

  const value = htmlValue(raw.valueCell, 'translation')

  if ('code' in value) {
    return { line: raw.line, id: raw.id, ...value }
  }

  return { ...base, original: original.doc, value: value.doc }
}

export interface BatchLimits {
  docs: number
  rows: number
  /** Size of the request body, UTF-8 JSON. */
  bytes: number
}

/**
 * One Apply request, as the database accepts it (`cms_texts_import_apply`:
 * 200 documents, 2000 rows, 2 MB of the JSON as jsonb prints it, which is a
 * little longer than the compact form sent: 1.5 MB leaves the margin).
 */
export const BATCH_LIMITS: BatchLimits = { docs: 200, rows: 2000, bytes: 1_500_000 }

/**
 * One request of kinds or Review (`cms_texts_import_kinds` / `_check`: 2000
 * rows, 4 MB). Review reads the whole document of each row (every text of a
 * 500 KB page, about 4 s), so a request of 1000 rows keeps the time of the
 * longest one (about 5 s) well inside the 8 s a request may last.
 */
export const CHECK_LIMITS = { rows: 1000, bytes: 3_000_000 }

/**
 * Rows in consecutive requests, each within `rows` and `bytes` (JSON, UTF-8):
 * large rich texts make fewer rows a request, never a request the server
 * refuses. A row alone over the byte limit goes alone (the server decides).
 */
export function chunkRows<R>(rows: readonly R[], limits: { rows: number, bytes: number } = CHECK_LIMITS): R[][] {
  const chunks: R[][] = []
  const encoder = new TextEncoder()
  let chunk: R[] = []
  let bytes = 2

  for (const row of rows) {
    const size = encoder.encode(JSON.stringify(row)).length + 1

    if (chunk.length > 0 && (chunk.length + 1 > limits.rows || bytes + size > limits.bytes)) {
      chunks.push(chunk)
      chunk = []
      bytes = 2
    }

    chunk.push(row)
    bytes += size
  }

  if (chunk.length > 0) {
    chunks.push(chunk)
  }

  return chunks
}

/**
 * Rows of Review in consecutive requests: like `chunkRows`, but a document is not
 * split between requests while it fits one (at most the 2000 rows the server takes).
 * The server counts the 1000 texts a translation holds inside one request, so the
 * rows of a document must meet in one to be counted together.
 */
export function chunkRowsByDocument<R extends { target: CmsTextsTarget }>(
  rows: readonly R[],
  limits: { rows: number, bytes: number } = CHECK_LIMITS,
  documentRows = 2000,
): R[][] {
  const chunks: R[][] = []
  const encoder = new TextEncoder()
  let chunk: R[] = []
  let bytes = 2

  for (const doc of byDocument(rows)) {
    if (doc.rows.length > documentRows) {
      // Past what one request takes: split (the rest of the limit is the server's per request).
      if (chunk.length > 0) {
        chunks.push(chunk)
        chunk = []
        bytes = 2
      }

      chunks.push(...chunkRows(doc.rows, { rows: documentRows, bytes: limits.bytes }))
      continue
    }

    const size = doc.rows.reduce((sum, row) => sum + encoder.encode(JSON.stringify(row)).length + 1, 0)

    if (chunk.length > 0 && (chunk.length + doc.rows.length > limits.rows || bytes + size > limits.bytes)) {
      chunks.push(chunk)
      chunk = []
      bytes = 2
    }

    chunk.push(...doc.rows)
    bytes += size
  }

  if (chunk.length > 0) {
    chunks.push(chunk)
  }

  return chunks
}

export interface BatchDoc<R> {
  target: CmsTextsTarget
  rows: R[]
}

/**
 * Documents in batches for Apply: a document is never split; a batch closes
 * before it would pass any limit, the size of its JSON included (rich text
 * grows). A document that alone passes a limit is not sent: it is returned
 * as too large, never split or dropped quietly.
 */
export function planBatches<R>(docs: readonly BatchDoc<R>[], limits: BatchLimits = BATCH_LIMITS) {
  const batches: BatchDoc<R>[][] = []
  const tooLarge: BatchDoc<R>[] = []
  let batch: BatchDoc<R>[] = []
  let rows = 0
  let bytes = 2
  const encoder = new TextEncoder()

  for (const doc of docs) {
    const size = encoder.encode(JSON.stringify(doc)).length + 1

    if (doc.rows.length > limits.rows || size + 2 > limits.bytes) {
      tooLarge.push(doc)
      continue
    }

    if (batch.length > 0 && (batch.length + 1 > limits.docs || rows + doc.rows.length > limits.rows || bytes + size > limits.bytes)) {
      batches.push(batch)
      batch = []
      rows = 0
      bytes = 2
    }

    batch.push(doc)
    rows += doc.rows.length
    bytes += size
  }

  if (batch.length > 0) {
    batches.push(batch)
  }

  return { batches, tooLarge }
}

/** Groups rows by document in lock order: pages by key, groups by key, entries by id. */
export function byDocument<R extends { target: CmsTextsTarget }>(rows: readonly R[]): BatchDoc<R>[] {
  const docs = new Map<string, BatchDoc<R>>()

  for (const row of rows) {
    const key = JSON.stringify(row.target)
    const doc = docs.get(key) ?? { target: row.target, rows: [] }
    doc.rows.push(row)
    docs.set(key, doc)
  }

  const rank = (target: CmsTextsTarget) => ('page' in target ? `0|${target.page}` : 'texts' in target ? `1|${target.texts}` : `2|${target.entry}`)
  return [...docs.values()].sort((a, b) => (rank(a.target) < rank(b.target) ? -1 : 1))
}
