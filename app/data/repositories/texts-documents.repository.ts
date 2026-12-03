import type { H3Event } from 'h3'
import type { CmsRichTextValue } from '../../types/primitives'
import type { Json } from '../database.types'
import { CmsDataError } from '../errors'
import { toCmsDataError } from '../supabase'

/**
 * Texts of documents (010c-1, MASTER_PLAN C-119…C-122): one way to write,
 * publish and discard texts of pages, groups of site texts and entries, in
 * the same drafts as Edit Mode and the entry editor.
 *
 * Every call that depends on the declarations passes the schema hash this tab
 * was built with; after a deployment the backend answers `schema_changed`
 * until the schema is synced and the page reloaded.
 */

/** A document whose texts are written: a page, a group of site texts, an entry. */
export type CmsTextsTarget =
  | { page: string }
  | { texts: string }
  | { entry: string, type: string }

/** A text: a string, a rich text document, or null (back to code / no translation). */
export type CmsTextValue = string | CmsRichTextValue | null

export interface CmsTextsSetResult {
  /** When the draft was saved; null when the draft equals Published (no draft left) or on conflict. */
  updatedAt: string | null
  /** Addresses whose value changed since the caller read it: nothing was written. */
  conflicts: string[]
}

export type CmsTextsRefusal =
  | 'no_draft'
  | 'changed'
  | 'open_in_editor'
  | 'other_changes'
  | 'entry_off_site'
  | 'entry_initial_draft'
  | 'slug_conflict'
  | 'schema'
  | 'not_found'
  | 'permission'

export interface CmsTextsActionResult {
  target: CmsTextsTarget
  status: 'published' | 'discarded' | 'skipped'
  reason: CmsTextsRefusal | null
}

/** A document with a draft in a language, as the Publish dialog lists it. */
export interface CmsTextsDraft {
  target: CmsTextsTarget
  kind: 'page' | 'texts' | 'entry'
  label: string | null
  entryType: string | null
  /** The marker for publish / discard: the draft time as the API returns it (microseconds kept). */
  draftUpdatedAt: string
  /** Why it cannot be published from the Texts screen; null when it can. */
  publishReason: CmsTextsRefusal | null
  /** Why it cannot be discarded from the Texts screen; null when it can. */
  discardReason: CmsTextsRefusal | null
}

export interface CmsSchemaState {
  hash: string
  buildId: string
  builtAt: string
}

export type CmsSchemaSyncResult =
  | { status: 'created' | 'updated' | 'marker' | 'same' | 'stale_build' }
  | { status: 'unavailable' }

export interface CmsTextsDocumentItem {
  target: CmsTextsTarget
  draftUpdatedAt: string
}

async function getAuthClient(request?: H3Event) {
  const { getSupabaseAuthClient } = await import('../supabase-auth')
  return getSupabaseAuthClient(request)
}

/**
 * Documents per request of Publish and Discard, and of a page of the list of
 * drafts. The server takes at most 1000 documents at a time, and the API
 * returns at most 1000 rows of an answer, cutting the rest without an error:
 * larger sets go in several requests, never in one that could be cut.
 */
export const TEXTS_BATCH = 200
export const DRAFTS_PAGE = 500
/** A guard for a loop over pages (50 000 documents), not a limit anyone reaches. */
const MAX_PAGES = 100

function chunks<T>(items: readonly T[], size: number): T[][] {
  const parts: T[][] = []

  for (let from = 0; from < items.length; from += size) {
    parts.push(items.slice(from, from + size))
  }

  return parts
}

function actionResults(rows: { target: Json, status: string, reason: string | null }[] | null): CmsTextsActionResult[] {
  return (rows ?? []).map(row => ({
    target: row.target as CmsTextsTarget,
    status: row.status as CmsTextsActionResult['status'],
    reason: (row.reason ?? null) as CmsTextsRefusal | null,
  }))
}

export function createTextsDocumentsRepository(request?: H3Event) {
  /**
   * Writes texts of one document in one language to its draft. `expected`
   * holds the value the caller read for an address (null: nothing stored);
   * a different current value returns it in `conflicts` and nothing is
   * written. `locked` while the document is open in an editor, `validation`
   * for what is not a text of the document, `schema_changed` after a deploy.
   */
  async function set(
    target: CmsTextsTarget,
    locale: string,
    entries: Record<string, CmsTextValue>,
    options: { expected?: Record<string, CmsTextValue>, schemaHash: string | null },
  ): Promise<CmsTextsSetResult> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_texts_set', {
      target: target as Json,
      target_locale: locale,
      entries: entries as Json,
      // PostgREST passes null through; the generated Args type has no nulls.
      expected: (options.expected ?? null) as Json,
      schema_hash: options.schemaHash as string,
    })

    if (error) {
      throw toCmsDataError(error, 'Failed to save texts')
    }

    const result = (data ?? {}) as { updatedAt?: string | null, conflicts?: string[] }
    return { updatedAt: result.updatedAt ?? null, conflicts: result.conflicts ?? [] }
  }

  /**
   * Publishes the drafts of a language on the chosen documents; each says what
   * happened. In requests of `TEXTS_BATCH` documents, one after the other (each
   * its own transaction, in the lock order of the server): a request that
   * fails stops the rest, and what was published before it stays published.
   */
  async function publish(locale: string, items: CmsTextsDocumentItem[], schemaHash: string): Promise<CmsTextsActionResult[]> {
    const results: CmsTextsActionResult[] = []

    for (const part of chunks(items, TEXTS_BATCH)) {
      const { data, error } = await (await getAuthClient(request)).rpc('cms_texts_publish', {
        target_locale: locale,
        items: part as unknown as Json,
        schema_hash: schemaHash,
      })

      if (error) {
        throw toCmsDataError(error, `Failed to publish texts in "${locale}"`)
      }

      results.push(...actionResults(data))
    }

    return results
  }

  /** Discards the drafts of a language on the chosen documents (texts-only drafts), in requests like `publish`. */
  async function discard(locale: string, items: CmsTextsDocumentItem[], schemaHash: string): Promise<CmsTextsActionResult[]> {
    const results: CmsTextsActionResult[] = []

    for (const part of chunks(items, TEXTS_BATCH)) {
      const { data, error } = await (await getAuthClient(request)).rpc('cms_texts_discard', {
        target_locale: locale,
        items: part as unknown as Json,
        schema_hash: schemaHash,
      })

      if (error) {
        throw toCmsDataError(error, `Failed to discard texts in "${locale}"`)
      }

      results.push(...actionResults(data))
    }

    return results
  }

  /**
   * Documents with a draft in `locale`, with why each cannot be published or
   * discarded here: all of them, read page by page (the server cuts one answer
   * at 1000 rows without saying so).
   */
  async function drafts(locale: string, schemaHash: string): Promise<CmsTextsDraft[]> {
    const client = await getAuthClient(request)
    const list: CmsTextsDraft[] = []

    for (let page = 0; page < MAX_PAGES; page++) {
      const { data, error } = await client.rpc('cms_texts_drafts', {
        target_locale: locale,
        schema_hash: schemaHash,
        page_limit: DRAFTS_PAGE,
        page_offset: list.length,
      })

      if (error) {
        throw toCmsDataError(error, `Failed to load drafts in "${locale}"`)
      }

      const rows = data ?? []

      list.push(...rows.map(row => ({
        target: row.target as CmsTextsTarget,
        kind: row.kind as CmsTextsDraft['kind'],
        label: row.label ?? null,
        entryType: row.entry_type ?? null,
        draftUpdatedAt: row.draft_updated_at,
        publishReason: (row.publish_reason ?? null) as CmsTextsRefusal | null,
        discardReason: (row.discard_reason ?? null) as CmsTextsRefusal | null,
      })))

      // Read them all: the server says how many there are, whatever it cut from a page;
      // without a count, a page shorter than asked is the last.
      const total = Number(rows[0]?.total_count)

      if (rows.length === 0 || (Number.isFinite(total) ? list.length >= total : rows.length < DRAFTS_PAGE)) {
        return list
      }
    }

    // Past the guard: not a silent cut, an error (a site this large needs its own screen).
    throw new CmsDataError('unknown', `Too many drafts in "${locale}" to list`)
  }

  /** A revision of a group of site texts back into its draft (Activity `restore`). */
  async function restoreGroup(
    group: string,
    locale: string,
    revisionId: string,
    options: { replaceDraft?: boolean, schemaHash: string },
  ): Promise<string | null> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_text_group_restore', {
      group_key: group,
      target_locale: locale,
      revision: revisionId,
      replace_draft: options.replaceDraft ?? false,
      schema_hash: options.schemaHash,
    })

    if (error) {
      throw toCmsDataError(error, `Failed to restore site texts "${group}"`)
    }

    return data ?? null
  }

  /** The schema the database holds now; null before the first sync. */
  async function schemaState(): Promise<CmsSchemaState | null> {
    const { data, error } = await (await getAuthClient(request))
      .from('cms_schema')
      .select('hash, build_id, built_at')
      .maybeSingle()

    if (error) {
      throw toCmsDataError(error, 'Failed to load the schema of the site')
    }

    return data ? { hash: data.hash, buildId: data.build_id, builtAt: data.built_at } : null
  }

  /**
   * Asks the server to write the declarations of its build into the
   * database. `unavailable` when the server has no secret key.
   */
  async function syncSchema(): Promise<CmsSchemaSyncResult> {
    try {
      const result = await $fetch<{ status: 'created' | 'updated' | 'marker' | 'same' | 'stale_build' }>(
        '/api/cms/schema/sync',
        { method: 'POST' },
      )

      return { status: result.status }
    }
    catch (cause) {
      const status = (cause as { statusCode?: number }).statusCode

      if (status === 503) {
        return { status: 'unavailable' }
      }

      const code = status === 401 || status === 403 ? 'permission_denied' : 'unknown'
      throw new CmsDataError(code, 'Failed to sync the schema of the site', { cause })
    }
  }

  /** Publications of a group of site texts in one language, newest first (Restore, 010c-3). */
  async function groupRevisions(group: string, locale: string): Promise<{ id: string, createdAt: string }[]> {
    const client = await getAuthClient(request)
    const { data: found, error: groupError } = await client.from('cms_text_groups').select('id').eq('key', group).maybeSingle()

    if (groupError) {
      throw toCmsDataError(groupError, `Failed to load site texts "${group}"`)
    }

    if (!found) {
      return []
    }

    const { data, error } = await client
      .from('cms_page_revisions')
      .select('id, created_at')
      .eq('page_id', found.id)
      .eq('locale', locale)
      .order('created_at', { ascending: false })
      .limit(30)

    if (error) {
      throw toCmsDataError(error, `Failed to load the history of site texts "${group}"`)
    }

    return (data ?? []).map(row => ({ id: row.id, createdAt: row.created_at }))
  }

  return { set, publish, discard, drafts, restoreGroup, groupRevisions, schemaState, syncSchema }
}
