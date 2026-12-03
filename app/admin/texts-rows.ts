import type { CmsTypeFieldPattern } from '../data/repositories/field-discovery.repository'
import type { CmsTextUnit, CmsTextsDocument } from '../data/repositories/texts-screen.repository'
import type { RegisteredField } from '../data/repositories/texts.repository'
import type { CmsTextValue } from '../data/repositories/texts-documents.repository'
import { richTextParagraphs } from '../editor/plain-text'
import { splitPath } from '../primitives/paths'
import { isRichTextDoc } from '../primitives/rich-text'
import { translationLeaf } from '../primitives/translation'
import type { CmsRichTextValue } from '../types/primitives'

/**
 * Rows of one document on the Texts screen (010c-3). Which texts there are is
 * the server's answer (`cms_texts_document` units, C-122); this only names
 * and orders them from metadata, which never adds or hides a text:
 *   - a page: its field registry (label from code, kind, block, item number);
 *   - site texts: the context of the key in cms.texts.ts;
 *   - an entry with fields: the labels of cms.content.ts;
 *   - an entry with a route: the patterns of its type (`sections.*.title`).
 * A text without metadata keeps its address as its name.
 */

export interface TextRowMeta {
  /** A label from code, if any. */
  label: string | null
  /** What kind of text, for a name when there is no label. */
  kind: 'heading' | 'text' | 'richText' | 'link' | 'button' | 'image' | null
  /** Number of the collection item (1-based) on the page. */
  item: number | null
  /** Block of the page, for a header row. */
  section: string | null
  /** Hint for whoever translates it (site texts). */
  context: string | null
  /** Place in the table, compared item by item. */
  order: number[]
}

export interface TextRow {
  unit: CmsTextUnit
  meta: TextRowMeta
  /** First row of a block: shows the block's header. */
  sectionStart: string | null
}

const NO_META: Omit<TextRowMeta, 'order'> = { label: null, kind: null, item: null, section: null, context: null }

function kindOf(field: { kind: string, tag: string | null }): TextRowMeta['kind'] {
  if (field.kind === 'text') {
    return /^h[1-6]$/.test(field.tag ?? '') ? 'heading' : 'text'
  }

  return ['richText', 'link', 'button', 'image'].includes(field.kind) ? field.kind as TextRowMeta['kind'] : null
}

/** A pattern of a type as a test of an address: `*` is one whole segment. */
function patternMatcher(pattern: string): RegExp {
  const parts = splitPath(pattern).map(segment => (segment === '*' ? '[^.]+' : segment.replace(/[$()*+.?[\\\]^{|}-]/g, '\\$&')))
  return new RegExp(`^${parts.join('\\.')}$`)
}

export interface TextRowsSources {
  /** A page's field registry. */
  registry?: readonly RegisteredField[]
  /** Site texts: key → context. */
  contexts?: Readonly<Record<string, string | undefined>>
  /** An entry with fields: field key → label. */
  fieldLabels?: Readonly<Record<string, string>>
  /** An entry with a route: the patterns of its type. */
  patterns?: readonly CmsTypeFieldPattern[]
}

/** What `rowSources` reads, handed over so this file stays free of the generated modules. */
export interface RowSourcesEnv {
  pages: readonly { key: string, fields: readonly RegisteredField[] }[]
  /** The patterns of the types with a route that the screen has read. */
  patterns: { get(type: string): readonly CmsTypeFieldPattern[] | undefined }
  /** Site texts declared in cms.texts.ts. */
  texts: readonly { key: string, context?: string }[]
  /** Types declared in cms.content.ts; `fields` is set for a type with fields. */
  types: readonly { key: string, fields?: Readonly<Record<string, { label?: unknown }>> | null }[]
  t: (key: string) => string
  /** A label of cms.content.ts in the language of the admin. */
  label: (value: unknown) => string
}

/**
 * The metadata that names and orders the texts of one document, the same for
 * the table of the Texts screen and for the `context` column of a translation
 * file: one builder, so a text is called the same in both.
 */
export function rowSources(
  doc: { kind: CmsTextsDocument['kind'], pageKey: string | null, entryType: string | null },
  env: RowSourcesEnv,
): TextRowsSources {
  if (doc.kind === 'page') {
    return { registry: env.pages.find(page => page.key === doc.pageKey)?.fields ?? [] }
  }

  if (doc.kind === 'texts') {
    return { contexts: Object.fromEntries(env.texts.map(text => [text.key, text.context])) }
  }

  const type = env.types.find(item => item.key === doc.entryType)

  if (type?.fields) {
    return {
      fieldLabels: {
        title: env.t('cms.texts.titleField'),
        ...Object.fromEntries(Object.entries(type.fields).map(([key, field]) => [key, env.label(field.label) || key])),
      },
    }
  }

  return { patterns: env.patterns.get(doc.entryType ?? '') ?? [] }
}

/**
 * Order of a text of an entry with a route: a collection keeps the place of
 * its first field; inside it, items in the order the entry stores them; in an
 * item, fields in page order (nested collections the same way down).
 */
function patternOrder(pattern: CmsTypeFieldPattern, all: readonly CmsTypeFieldPattern[], items: readonly number[]): number[] {
  const segments = splitPath(pattern.pattern)
  const order: number[] = []
  let star = 0

  segments.forEach((segment, index) => {
    if (segment !== '*') {
      return
    }

    const prefix = `${segments.slice(0, index + 1).join('.')}.`
    const first = Math.min(...all.filter(item => item.pattern.startsWith(prefix)).map(item => item.position ?? 5_000))
    order.push(first, items[star] ?? 0)
    star++
  })

  return [...order, pattern.position ?? 5_000]
}

export function metaOf(document: Pick<CmsTextsDocument, 'kind'>, unit: Pick<CmsTextUnit, 'address' | 'items'>, index: number, sources: TextRowsSources): TextRowMeta {
  const address = unit.address

  if (document.kind === 'page') {
    const field = sources.registry?.find(item => translationLeaf(item.kind, item.address) === address)

    return field
      ? { label: field.label, kind: kindOf(field), item: field.item, section: field.section, context: null, order: [field.position ?? index] }
      : { ...NO_META, order: [10_000, index] }
  }

  if (document.kind === 'texts') {
    return { ...NO_META, context: sources.contexts?.[address] ?? null, order: [index] }
  }

  if (sources.fieldLabels) {
    const key = address.endsWith('.label') ? address.slice(0, -'.label'.length) : address
    const at = Object.keys(sources.fieldLabels).indexOf(key)

    return { ...NO_META, label: sources.fieldLabels[key] ?? null, order: at >= 0 ? [at] : [10_000, index] }
  }

  const patterns = sources.patterns ?? []

  for (const pattern of patterns) {
    const leaf = translationLeaf(pattern.kind, pattern.pattern)

    if (leaf && patternMatcher(leaf).test(address)) {
      return {
        ...NO_META,
        label: pattern.label,
        kind: kindOf({ kind: pattern.kind, tag: pattern.tag }),
        item: unit.items?.at(-1) ?? null,
        order: patternOrder(pattern, patterns, unit.items ?? []),
      }
    }
  }

  // No metadata: the server's order (place on the page, then items, then address).
  return { ...NO_META, item: unit.items?.at(-1) ?? null, order: [10_000_000, index] }
}

function compareOrder(a: readonly number[], b: readonly number[]): number {
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? -1) - (b[index] ?? -1)

    if (difference !== 0) {
      return difference
    }
  }

  return 0
}

export function buildTextRows(document: CmsTextsDocument, sources: TextRowsSources): TextRow[] {
  const rows = document.units
    .map((unit, index) => ({ unit, meta: metaOf(document, unit, index, sources) }))
    .sort((a, b) => compareOrder(a.meta.order, b.meta.order))

  return rows.map((row, index) => {
    const previous = rows[index - 1]
    const sectionStart = row.meta.section && row.meta.section !== previous?.meta.section ? row.meta.section : null
    return { ...row, sectionStart }
  })
}

/** Plain text of a value for a read-only cell or a search line. */
export function plainOf(value: CmsTextValue | undefined): string {
  if (typeof value === 'string') {
    return value
  }

  return isRichTextDoc(value) ? richTextParagraphs(value) : ''
}

/**
 * A text as a rich text document, one paragraph per non-blank line: how the
 * text from code of a rich field is shown and written (the same as the
 * original of a translation file, `cms_texts_file_original`).
 */
export function richFromText(text: string): CmsRichTextValue {
  const lines = text.replace(/\r\n/g, '\n').split('\n').filter(line => line.trim() !== '')
  return { type: 'doc', content: lines.map(line => ({ type: 'paragraph', content: [{ type: 'text', text: line }] })) }
}

/** The text a reader sees in the original: the stored one, else the text from code. */
export function originalOf(unit: CmsTextUnit): CmsTextValue {
  return unit.original ?? unit.codeText ?? null
}

/** A value holds text a reader sees (the test of cms_texts_has_text). */
export function hasText(value: CmsTextValue | undefined): boolean {
  return /\S/.test(plainOf(value))
}

/**
 * Characters of a text as the database counts them (`char_length`: code
 * points), not UTF-16 units: an emoji is one, so the limit of 2000 is the same
 * in the field, the file and the server.
 */
export function countCharacters(value: string): number {
  let count = 0

  for (const _ of value) {
    count++
  }

  return count
}

/**
 * A count with its thousands apart by a narrow space, the same in every
 * language of the admin: "3 005", "48 023" (with tabular numerals in CSS).
 */
export function formatCount(value: number): string {
  return String(Math.trunc(value)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u202F')
}

/** A key as words: `case-study` → "Case study". */
export function humanize(key: string): string {
  return key.charAt(0).toUpperCase() + key.slice(1).replace(/[-_]/g, ' ')
}

/**
 * What a person calls a text, the same on the screen and in a translation
 * file: a site text by its human name (context); a labelled text by its
 * label; an unlabelled one by its kind (a page) or by its address (an entry:
 * "Client" says more than "Text"); in a collection with the item ("item 2.1").
 * `t` gives the words of the admin (`cms.texts.kinds.*`, `cms.texts.inItem`).
 */
export function textName(
  kind: CmsTextsDocument['kind'],
  row: { unit: Pick<CmsTextUnit, 'address' | 'items'>, meta: TextRowMeta },
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (kind === 'texts') {
    return row.meta.context || row.unit.address
  }

  const segments = row.unit.address.split('.')
  const fromAddress = humanize(segments.at(-1) === 'label' || segments.at(-1) === 'alt' ? segments.at(-2) ?? '' : segments.at(-1) ?? '')
  const named = row.meta.label || (kind === 'page' && row.meta.kind ? t(`cms.texts.kinds.${row.meta.kind}`) : fromAddress)
  const item = row.unit.items && row.unit.items.length > 0 ? row.unit.items.join('.') : row.meta.item

  return item ? t('cms.texts.inItem', { name: named, number: item }) : named
}
