import type { H3Event } from 'h3'
import type { Json } from '../database.types'
import { toCmsDataError } from '../supabase'
import type { CmsTextsTarget, CmsTextValue } from './texts-documents.repository'

/**
 * Translation file (010c-4, C-124, C-125): export of the texts of chosen
 * documents, Review of an import and its Apply, batch by batch. The server
 * decides which texts exist and whether a value may be written; nothing is
 * stored about an import, the drafts are its result.
 */

/** What to export: pages, groups of site texts, entries of types ("*": all). */
export interface CmsTextsSelection {
  pages?: '*' | string[]
  texts?: '*' | string[]
  types?: Record<string, { entries: '*' | string[], archived?: boolean }>
}

export interface CmsTextsExportRow {
  kind: 'page' | 'texts' | 'entry'
  target: CmsTextsTarget
  entryType: string | null
  /** Page key, group key or entry title. */
  title: string | null
  address: string
  leaf: 'text' | 'rich'
  maxLength: number | null
  /** The original a reader sees: stored, else from code. */
  original: CmsTextValue
  translation: CmsTextValue
  items: number[] | null
}

export interface CmsTextsExportPage {
  rows: CmsTextsExportRow[]
  docs: number
  /** Cursor of the next page; null after the last one. */
  next: string | null
}

export type CmsTextsCheckStatus =
  | 'ready' | 'already_applied' | 'exists' | 'empty' | 'original_changed' | 'kind_changed' | 'not_a_text'
  | 'invalid' | 'not_found' | 'open_in_editor' | 'schema' | 'duplicate'

/** How a field is written now: a string or a rich text document. */
export type CmsTextsLeaf = 'text' | 'rich'

export interface CmsTextsKindResult {
  i: number
  /** Set when the address is a text of the document. */
  leaf?: CmsTextsLeaf
  /** Else why not: `not_found`, `schema`, `not_a_text`. */
  status?: 'not_found' | 'schema' | 'not_a_text'
}

export interface CmsTextsCheckResult {
  i: number
  status: CmsTextsCheckStatus
  reason?: string
  leaf?: CmsTextsLeaf
  /** The translation now: Apply expects it. */
  previous?: CmsTextValue
}

export interface CmsTextsImportRow {
  i: number
  address: string
  /** The kind the value was read as: a field that is another kind now is a conflict, never converted. */
  leaf: CmsTextsLeaf
  original: CmsTextValue
  value: CmsTextValue
  previous: CmsTextValue
}

export type CmsTextsApplyStatus = 'applied' | 'already_applied' | 'conflict' | 'skipped' | 'failed'

export interface CmsTextsApplyResult {
  i: number
  status: CmsTextsApplyStatus
  reason?: string
  /** The rule that refused a value (`required`, `too_long`, `not_valid`, `not_a_text`). */
  rule?: string
  /** The SQLSTATE of an error of the document: never its text. */
  code?: string
}

/** One item of an import with publication (020-6): its rows, the marker of its Review and a version id made once. */
export interface CmsTextsImportPublishDoc {
  target: CmsTextsTarget
  rows: CmsTextsImportRow[]
  marker: string
  versionId: string
}

/** What became of an item of an import with publication. */
export interface CmsTextsImportItemResult {
  target: CmsTextsTarget
  /**
   * `published` / `already_published` (a retry); `changed` (since Review: rows in the draft, not published);
   * `partial` (not every row written as agreed); `nothing_written`; `skipped` (refused, with `reason`).
   */
  status: 'published' | 'already_published' | 'changed' | 'partial' | 'nothing_written' | 'skipped'
  reason?: string
  details?: { gaps?: Array<{ locale: string, count: number, addresses: string[] }>, locales?: string[] } | null
}

export interface CmsTextsImportPublishResult {
  rows: CmsTextsApplyResult[]
  items: CmsTextsImportItemResult[]
}

async function getAuthClient(request?: H3Event) {
  const { getSupabaseAuthClient } = await import('../supabase-auth')
  return getSupabaseAuthClient(request)
}

export function createTextsFileRepository(request?: H3Event) {
  /** One page of export rows, `pageDocs` documents after `cursor`. */
  async function exportPage(
    locale: string,
    selection: CmsTextsSelection,
    onlyUntranslated: boolean,
    schemaHash: string | null,
    cursor: string | null,
    pageDocs = 200,
  ): Promise<CmsTextsExportPage> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_texts_export', {
      target_locale: locale,
      selection: selection as Json,
      only_untranslated: onlyUntranslated,
      schema_hash: schemaHash as string,
      after_cursor: cursor as string,
      page_docs: pageDocs,
    })

    if (error) {
      throw toCmsDataError(error, 'Failed to export texts')
    }

    return data as unknown as CmsTextsExportPage
  }

  /** The kind of each field of a batch of rows (at most 2000): from the field, never from a cell. */
  async function kinds(
    locale: string,
    rows: { i: number, target: CmsTextsTarget, address: string }[],
    schemaHash: string | null,
  ): Promise<CmsTextsKindResult[]> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_texts_import_kinds', {
      target_locale: locale,
      rows: rows as unknown as Json,
      schema_hash: schemaHash as string,
    })

    if (error) {
      throw toCmsDataError(error, 'Failed to read the kinds of the fields')
    }

    return data as unknown as CmsTextsKindResult[]
  }

  /** Review: what an import would do with each row (at most 2000), without writing. */
  async function check(
    locale: string,
    rows: { i: number, target: CmsTextsTarget, address: string, leaf: CmsTextsLeaf, original: CmsTextValue, value: CmsTextValue }[],
    schemaHash: string | null,
  ): Promise<CmsTextsCheckResult[]> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_texts_import_check', {
      target_locale: locale,
      rows: rows as unknown as Json,
      schema_hash: schemaHash as string,
    })

    if (error) {
      throw toCmsDataError(error, 'Failed to check the file')
    }

    return data as unknown as CmsTextsCheckResult[]
  }

  /** Apply of one batch of documents: one request, one transaction; each row says what happened. */
  async function apply(
    locale: string,
    docs: { target: CmsTextsTarget, rows: CmsTextsImportRow[] }[],
    overwrite: boolean,
    schemaHash: string | null,
  ): Promise<CmsTextsApplyResult[]> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_texts_import_apply', {
      target_locale: locale,
      docs: docs as unknown as Json,
      overwrite,
      schema_hash: schemaHash as string,
    })

    if (error) {
      throw toCmsDataError(error, 'Failed to import texts')
    }

    return data as unknown as CmsTextsApplyResult[]
  }

  /**
   * Apply with publication (020-6), up to 20 items: each written as Apply
   * writes it and, when every agreed row was written and the item did not
   * change since Review, saved to the site through the gate of every
   * publication. A retry with the same version ids is recognised.
   */
  async function importPublish(
    locale: string,
    docs: CmsTextsImportPublishDoc[],
    overwrite: boolean,
    schemaHash: string | null,
  ): Promise<CmsTextsImportPublishResult> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_texts_import_publish', {
      target_locale: locale,
      docs: docs as unknown as Json,
      overwrite,
      schema_hash: schemaHash as string,
    })

    if (error) {
      throw toCmsDataError(error, 'Failed to import and publish texts')
    }

    return data as unknown as CmsTextsImportPublishResult
  }

  return { exportPage, kinds, check, apply, importPublish }
}
