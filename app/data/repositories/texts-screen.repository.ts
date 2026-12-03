import type { H3Event } from 'h3'
import type { Json } from '../database.types'
import { toCmsDataError } from '../supabase'
import type { CmsTextsTarget, CmsTextValue } from './texts-documents.repository'

/**
 * Reads of the Texts screen (010c-3). The server decides which texts a
 * document has (`cms_texts_units`, the write rule of `cms_texts_set`), so the
 * editor rows, the counters and the search show the same set; the screen
 * only adds labels and order from metadata. Writes stay in
 * `texts-documents.repository`.
 */

export type CmsTextsKind = 'page' | 'texts' | 'entry'

/** One text of a document in a language. */
export interface CmsTextUnit {
  address: string
  leaf: 'text' | 'rich'
  maxLength: number | null
  required: boolean
  /** Text from code: a page's registry, a site text's default; null for entries. */
  codeText: string | null
  /**
   * The original can go back to its text from code (Reset): false inside a
   * collection the original stores, which has no text from code to return to.
   */
  returnable: boolean
  /** The stored original; null: none (the text from code shows). The `expected` of a write of the original. */
  original: CmsTextValue
  /** The stored translation (null in the original language). The `expected` of a write of a translation. */
  translation: CmsTextValue
  /** The original holds text: counted in progress. */
  counted: boolean
  /** Counted and translated (a fallback never counts). */
  translated: boolean
  /** Positions (1-based) of the collection items on the way, for page order; null when none. */
  items: number[] | null
}

export interface CmsTextsDocument {
  kind: CmsTextsKind
  key: string
  entryType: string | null
  /** Title of an entry from its original. */
  title: string | null
  archived: boolean | null
  /** Open in an editor now: read only here. */
  openInEditor: boolean
  openBy: string | null
  /** The draft of the language, when there is one. */
  draftUpdatedAt: string | null
  units: CmsTextUnit[]
}

export interface CmsTextsProgress {
  kind: 'page' | 'texts' | 'type'
  key: string
  total: number
  translated: number
}

export interface CmsTextsEntryRow {
  id: string
  title: string | null
  slug: string | null
  status: string
  updatedAt: string | null
  archivedAt: string | null
  total: number
  translated: number
}

export interface CmsTextsEntriesPage {
  entries: CmsTextsEntryRow[]
  /** All entries that match, across pages. */
  total: number
}

export interface CmsTextsEntriesQuery {
  search?: string | null
  /** false (default): without the archive; null: with it. */
  archived?: boolean | null
  sort?: 'manual' | 'newest' | 'title' | 'updated'
  limit?: number
  offset?: number
}

export interface CmsTextsSearchHit {
  kind: CmsTextsKind
  target: CmsTextsTarget
  /** Page key, group key or entry title. */
  title: string | null
  address: string
  leaf: 'text' | 'rich'
  originalText: string | null
  translationText: string | null
}

export interface CmsTextsSearchPage {
  hits: CmsTextsSearchHit[]
  total: number
}

async function getAuthClient(request?: H3Event) {
  const { getSupabaseAuthClient } = await import('../supabase-auth')
  return getSupabaseAuthClient(request)
}

function describe(target: CmsTextsTarget): string {
  return 'page' in target ? `page "${target.page}"` : 'texts' in target ? `site texts "${target.texts}"` : `entry ${target.entry}`
}

export function createTextsScreenRepository(request?: H3Event) {
  /**
   * Counters by page, group of site texts and type. `types`: the types to
   * count (null: all, []: none); a large site counts the open type only.
   */
  async function progress(locale: string, schemaHash: string | null, types: string[] | null = null): Promise<CmsTextsProgress[]> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_texts_progress', {
      target_locale: locale,
      schema_hash: schemaHash as string,
      ...(types ? { entry_types: types } : {}),
    })

    if (error) {
      throw toCmsDataError(error, 'Failed to count texts')
    }

    return (data ?? []).map(row => ({
      kind: row.kind as CmsTextsProgress['kind'],
      key: row.key,
      total: row.total,
      translated: row.translated,
    }))
  }

  /**
   * The counters of one type, `batch` entries after `after` (by id): a type of
   * thousands is counted slice by slice, as one request would not last (a cold
   * read is about 2 ms an entry). `next`: the cursor of the next slice, null
   * after the last.
   */
  async function progressSlice(
    locale: string,
    schemaHash: string | null,
    type: string,
    after: string | null,
    batch = 300,
  ): Promise<{ docs: number, total: number, translated: number, next: string | null }> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_texts_progress_entries', {
      target_locale: locale,
      schema_hash: schemaHash as string,
      entry_type: type,
      ...(after ? { after_id: after } : {}),
      batch,
    })

    if (error) {
      throw toCmsDataError(error, 'Failed to count texts')
    }

    const row = data?.[0]
    return { docs: row?.docs ?? 0, total: row?.total ?? 0, translated: row?.translated ?? 0, next: row?.last_id ?? null }
  }

  /** One page of the entries of a type, in the order of the entries list, with counters. */
  async function entries(type: string, locale: string, schemaHash: string, query: CmsTextsEntriesQuery = {}): Promise<CmsTextsEntriesPage> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_texts_entries', {
      entry_type: type,
      target_locale: locale,
      schema_hash: schemaHash,
      search: (query.search ?? null) as string,
      archived: (query.archived === undefined ? false : query.archived) as boolean,
      sort: query.sort ?? 'manual',
      page_limit: query.limit ?? 50,
      page_offset: query.offset ?? 0,
    })

    if (error) {
      throw toCmsDataError(error, `Failed to list the entries of "${type}"`)
    }

    const rows = data ?? []

    return {
      entries: rows.map(row => ({
        id: row.id,
        title: row.title,
        slug: row.slug,
        status: row.status,
        updatedAt: row.updated_at,
        archivedAt: row.archived_at,
        total: row.total,
        translated: row.translated,
      })),
      total: Number(rows[0]?.total_count ?? 0),
    }
  }

  /** One document with its texts in `locale`; `schemaHash` may be null for a page. */
  async function document(target: CmsTextsTarget, locale: string, schemaHash: string | null): Promise<CmsTextsDocument> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_texts_document', {
      target: target as Json,
      target_locale: locale,
      schema_hash: schemaHash as string,
    })

    if (error) {
      throw toCmsDataError(error, `Failed to load ${describe(target)}`)
    }

    return data as unknown as CmsTextsDocument
  }

  /** Texts of the whole site that contain `query` (from 2 characters), a page at a time. */
  async function search(
    locale: string,
    query: string,
    schemaHash: string | null,
    options: { archived?: boolean, limit?: number, offset?: number } = {},
  ): Promise<CmsTextsSearchPage> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_texts_search', {
      target_locale: locale,
      query,
      schema_hash: schemaHash as string,
      include_archived: options.archived ?? false,
      page_limit: options.limit ?? 50,
      page_offset: options.offset ?? 0,
    })

    if (error) {
      throw toCmsDataError(error, 'Failed to search texts')
    }

    const rows = data ?? []

    return {
      hits: rows.map(row => ({
        kind: row.kind as CmsTextsKind,
        target: row.target as CmsTextsTarget,
        title: row.title,
        address: row.address,
        leaf: row.leaf as CmsTextsSearchHit['leaf'],
        originalText: row.original_text,
        translationText: row.translation_text,
      })),
      total: Number(rows[0]?.total_count ?? 0),
    }
  }

  return { progress, progressSlice, entries, document, search }
}
