import type { CmsTextsTarget, CmsTextValue } from '../../data/repositories/texts-documents.repository'
import { isRichTextDoc } from '../../primitives/rich-text'
import type { CmsRichTextValue } from '../../types/primitives'
import { writeCsv } from './csv'
import type { Leaf } from './file'

/**
 * What Review knows of each row of a file (010c-4): the server's verdict
 * beside the row, and the plan that follows from it and from Overwrite. Pure:
 * the dialog shows it, the composable sends from it, the report is built
 * from it and from what Apply answered.
 */

export type ReviewStatus =
  | 'ready' | 'exists' | 'already_applied' | 'empty'
  | 'original_changed' | 'kind_changed' | 'invalid' | 'not_a_text' | 'not_found'
  | 'open_in_editor' | 'schema' | 'duplicate' | 'file'

export interface ReviewRow {
  /** Line of the file (record number, the header is line 1). */
  line: number
  id: string
  /** Text of the `context` column: what a person reads beside the id. */
  context: string
  target: CmsTextsTarget
  address: string
  /** The kind the server says the field is now; null when it is not a text. */
  leaf: Leaf | null
  /** As read as that kind (a string, or a rich text document). */
  original: CmsTextValue
  /** The translation to write; null: the cell is empty. */
  value: CmsTextValue
  /** The translation now (Apply expects it). */
  previous: CmsTextValue
  status: ReviewStatus
  /** Why, for a problem: the rule that refused it (`required`, `too_long`, …) or the code of the problem of the file. */
  reason: string | null
  /** Parameters of a problem of the file (`cms.texts.file.problems.*`). */
  params?: Record<string, string | number> | null
}

/** What a row is in the plan: a new translation, a replacement, nothing to do, left out, a problem. */
export type ReviewCategory = 'new' | 'replace' | 'unchanged' | 'skipped' | 'problem'

export function categoryOf(row: Pick<ReviewRow, 'status'>, overwrite: boolean): ReviewCategory {
  switch (row.status) {
    case 'ready':
      return 'new'
    case 'exists':
      return overwrite ? 'replace' : 'skipped'
    case 'already_applied':
      return 'unchanged'
    case 'empty':
    case 'open_in_editor':
      return 'skipped'
    default:
      return 'problem'
  }
}

/** Rows Apply is asked to write: exactly what "Import N" says. */
export function willWrite(row: Pick<ReviewRow, 'status'>, overwrite: boolean): boolean {
  const category = categoryOf(row, overwrite)
  return category === 'new' || category === 'replace'
}

/**
 * A text for reading in Review: a string as it is; a rich text as its words,
 * a paragraph per line and a hard break as a line break. Text only, never
 * HTML: nothing of the file is rendered as markup.
 */
export function readableText(value: CmsTextValue): string {
  if (typeof value === 'string') {
    return value
  }

  if (!isRichTextDoc(value)) {
    return ''
  }

  return ((value as unknown as CmsRichTextValue).content ?? [])
    .map(paragraph => (paragraph.content ?? []).map(node => (node.type === 'hardBreak' ? '\n' : node.text)).join(''))
    .join('\n')
}

/**
 * A rich text document cut to `max` characters of text, its formatting kept:
 * Review shows formatting (bold, italic, a link, a colour) as short as the
 * plain text it showed before. Paragraphs past the limit are dropped; `…` ends
 * a cut text.
 */
export function shortRichText(doc: CmsRichTextValue, max = 240): CmsRichTextValue {
  let left = max
  const content: CmsRichTextValue['content'] = []

  for (const paragraph of doc.content ?? []) {
    if (left <= 0) {
      break
    }

    const nodes: NonNullable<NonNullable<CmsRichTextValue['content']>[number]['content']> = []

    for (const node of paragraph.content ?? []) {
      if (left <= 0) {
        break
      }

      if (node.type === 'hardBreak') {
        nodes.push(node)
        continue
      }

      const chars = [...node.text]
      const text = chars.length > left ? `${chars.slice(0, left).join('')}…` : node.text
      left -= chars.length
      nodes.push({ ...node, text })
    }

    content.push(nodes.length > 0 ? { type: 'paragraph', content: nodes } : { type: 'paragraph' })
  }

  return { type: 'doc', content }
}

export type ReportStatus = 'applied' | 'already_applied' | 'conflict' | 'skipped' | 'failed' | 'not_sent' | 'unconfirmed'

export interface ReportRow {
  line: number
  id: string | null
  status: ReportStatus
  reason: string | null
  /** More about a failure: the rule or problem code (`params` for a problem of the file), or the SQLSTATE of an error. */
  detail: string | null
  params?: Record<string, string | number> | null
}

/**
 * The report line of a row Apply was not asked to write: what Review found
 * (a conflict, a problem, nothing to do). Rows Apply wrote are reported from
 * its answer, not from this.
 */
export function plannedReport(row: ReviewRow): ReportRow {
  const line = { line: row.line, id: row.id || null, detail: null as string | null }

  switch (row.status) {
    case 'exists':
      // Only without Overwrite (with it the row is written, not planned here).
      return { ...line, status: 'skipped', reason: 'exists' }
    case 'already_applied':
      return { ...line, status: 'already_applied', reason: null }
    case 'original_changed':
    case 'kind_changed':
      return { ...line, status: 'conflict', reason: row.status }
    case 'invalid':
    case 'file':
      return { ...line, status: 'failed', reason: row.status === 'file' ? 'file' : 'invalid', detail: row.reason, params: row.params ?? null }
    default:
      return { ...line, status: 'skipped', reason: row.status }
  }
}

/**
 * The report as CSV, with the same guard against formulas as the file of
 * texts. `describe` words a row's detail in the language of the admin.
 */
export function reportToCsv(report: readonly ReportRow[], describe: (row: ReportRow) => string): string {
  return writeCsv([
    ['line', 'id', 'status', 'reason', 'detail'],
    ...report.map(row => [String(row.line), row.id ?? '', row.status, row.reason ?? '', describe(row)]),
  ])
}
