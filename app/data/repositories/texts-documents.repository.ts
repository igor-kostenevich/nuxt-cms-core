import type { H3Event } from 'h3'
import type { CmsRichTextValue } from '../../types/primitives'
import type { Json } from '../database.types'
import { CmsDataError } from '../errors'
import { toCmsDataError } from '../supabase'
import type { CmsItemRefusal } from './items.repository'

/**
 * Texts of documents (010c-1, MASTER_PLAN C-119…C-122): one way to write
 * texts of pages, groups of site texts and entries, in the same drafts as Edit
 * Mode and the entry editor. Publish, Discard, Restore and the list of drafts
 * are per item since 020-1 (items.repository).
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

/** What a Publish or Discard from the Texts screen did with one item. */
export interface CmsTextsActionResult {
  target: CmsTextsTarget
  status: 'published' | 'discarded' | 'skipped'
  reason: CmsItemRefusal | null
}

export interface CmsSchemaState {
  hash: string
  buildId: string
  builtAt: string
}

export type CmsSchemaSyncResult =
  | { status: 'created' | 'updated' | 'marker' | 'same' | 'stale_build' }
  | { status: 'unavailable' }

async function getAuthClient(request?: H3Event) {
  const { getSupabaseAuthClient } = await import('../supabase-auth')
  return getSupabaseAuthClient(request)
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

      // 401: the route found no valid session (023); 403: the session lacks the right.
      const code = status === 401 ? 'auth_rejected' : status === 403 ? 'permission_denied' : 'unknown'
      throw new CmsDataError(code, 'Failed to sync the schema of the site', { cause })
    }
  }

  return { set, schemaState, syncSchema }
}
