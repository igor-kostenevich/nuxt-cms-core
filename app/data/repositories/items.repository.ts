import type { H3Event } from 'h3'
import type { PostgrestError } from '@supabase/supabase-js'
import type { Json } from '../database.types'
import { CmsDataError } from '../errors'
import { UUID_PATTERN } from '../ids'
import { toCmsDataError } from '../supabase'
import type { CmsTextsTarget } from './texts-documents.repository'

/**
 * Publication of an item (020-1, 020-2): a page, a group of site texts or an
 * entry goes on the site whole, in every language at once, through one server
 * path. Every action is confirmed with the item's marker from `preview` (what
 * the person saw); the server refuses it when anything changed since. Content
 * is still stored per language; only its life cycle is the item's.
 */

/** An item: the same address as a document of the Texts screen. */
export type CmsItemTarget = CmsTextsTarget

/** Why the server did not act on an item (a refusal, not a failure). */
export type CmsItemRefusal =
  | 'changed'
  | 'incomplete'
  | 'other_changes'
  | 'open_in_editor'
  | 'lock_lost'
  | 'slug_conflict'
  | 'slug_required'
  | 'schema'
  | 'version_conflict'
  | 'invalid_version'
  | 'no_draft'
  | 'entry_off_site'
  | 'entry_initial_draft'
  | 'no_original'
  | 'not_found'

/** Untranslated texts of one active language: how many, and the first addresses. */
export interface CmsItemGaps {
  locale: string
  count: number
  addresses: string[]
}

/** One language of an item, as a confirmation shows it. */
export interface CmsItemLocale {
  locale: string
  active: boolean
  isDefault: boolean
  /** A draft of this language, saved then; null: none. */
  draftUpdatedAt: string | null
  /** Who saved that draft last (a member of the CMS; null otherwise). */
  draftBy: string | null
  /** The draft was saved last by the person asking (Discard warns about other people's work). */
  draftMine: boolean
  /** How many texts / values the draft changes against what is published; null: no draft. */
  changes: number | null
  publishedAt: string | null
  /** The draft changes more than texts (images, links, structure). */
  otherChanges: boolean
}

export interface CmsItemPreview {
  target: CmsItemTarget
  kind: 'page' | 'texts' | 'entry' | null
  /** What a confirmation carries back; opaque. Null when the item does not exist. */
  marker: string | null
  /** On the site: a page, site texts, an entry published in its original and not taken off. */
  live: boolean
  archived: boolean
  /** An entry whose original was published (a never-published entry has no Discard: it is deleted). */
  originalPublished: boolean
  openInEditor: boolean
  openBy: string | null
  locales: CmsItemLocale[]
  /** What the publication would add to the untranslated texts of an active language: it blocks. */
  gaps: CmsItemGaps[]
  /** Every text left untranslated after the publication (old gaps too), per active language. */
  missing: CmsItemGaps[]
  /** Why it cannot be published now; null: it can (the server checks again). */
  blocked: 'not_found' | 'schema' | 'no_draft' | 'incomplete' | null
}

/** A confirmed publication of one item. `versionId` is made once per confirmation (a retry sends the same). */
export interface CmsItemPublication {
  target: CmsItemTarget
  marker: string
  versionId: string
  /** Edit Mode proves its session; other paths are refused while the item is open in an editor. */
  lockToken?: string | null
}

export interface CmsItemPublishResult {
  target: CmsItemTarget
  status: 'published' | 'already_published' | 'skipped'
  reason: CmsItemRefusal | null
  publishedAt: string | null
  /** The languages whose drafts went on the site. */
  locales: string[]
  /** For `incomplete`: what the publication would leave untranslated. */
  gaps: CmsItemGaps[]
}

/**
 * A publication in requests that stopped at one of them (020-9): what is
 * known of the items it did not answer for. The items of earlier requests
 * have their results; nothing is sent after the failed request.
 */
export interface CmsItemPublishInterruption {
  /** Why the request failed. */
  error: CmsDataError
  /** The items of the failed request. */
  failed: CmsItemTarget[]
  /**
   * The answer was lost (the network, a gateway): the items of the failed
   * request may have gone on the site. Otherwise the server refused the
   * request and none of them went (one transaction).
   */
  unknown: boolean
  /** The items of the requests after it: never sent. */
  unsent: CmsItemTarget[]
}

export interface CmsItemPublishOutcome {
  /** One result per item the server answered for, in the order sent. */
  results: CmsItemPublishResult[]
  /** Null: every request was answered. */
  interrupted: CmsItemPublishInterruption | null
}

/**
 * An item with unpublished changes (020-3): a draft in at least one language.
 * Why it cannot go on the site now is not here: that is the item's preview.
 */
export interface CmsItemDraft {
  target: CmsItemTarget
  kind: 'page' | 'texts' | 'entry'
  label: string | null
  entryType: string | null
  /** The languages with a draft, hidden ones too. */
  locales: string[]
  /** The latest draft of the item. */
  draftUpdatedAt: string
  /** On the site: pages and site texts always; an entry published in its original and not taken off. */
  live: boolean
}

/**
 * A row of the history of an item (020-7): a version (every language one
 * publication put on the site) or a legacy revision (one language, before 020).
 */
export interface CmsItemVersion {
  /** The revision a Restore names (and the cursor of the next page). */
  revision: string
  /** Null: a legacy revision. */
  versionId: string | null
  createdAt: string
  /** The languages it holds (one for a legacy revision). */
  locales: string[]
  legacy: boolean
  /** Who published it: a member of the CMS; null otherwise. */
  author: string | null
  /** Where it was published from, by its Activity event (`editor` / `texts` / `csv`); null: not known. */
  source: string | null
  /** What the site shows now (never for an entry that is not on the site). */
  current: boolean
}

/** Rows of history per page. */
export const VERSIONS_PAGE = 30

/** 'editor': Edit Mode and the entry editor (everything the item holds); 'texts': the Texts screen (texts only). */
export type CmsItemSource = 'editor' | 'texts'

/** Items per publication request (the server takes at most 20, each in its own subtransaction). */
export const ITEMS_BATCH = 20
/** Items per preview request. */
export const PREVIEW_BATCH = 200
/** Items per page of the list of items with drafts (the server takes at most 1000). */
export const DRAFTS_PAGE = 500
/** A guard for the loop over pages (50 000 items), not a limit anyone reaches. */
const MAX_DRAFT_PAGES = 100

/**
 * The server's refusal code (cms_item_reason) of each reason. Its error of the
 * data layer is the one the code maps to for every call (`toCmsDataError`):
 * one mapping, so a refusal of one item and the same code from any other call
 * read the same.
 */
const REFUSAL_CODES: Record<CmsItemRefusal, string> = {
  changed: 'CMSCH',
  incomplete: 'CMSIG',
  other_changes: 'CMSOC',
  open_in_editor: 'CMSLK',
  lock_lost: 'CMSLL',
  slug_conflict: 'CMSSL',
  slug_required: 'CMSSR',
  schema: 'CMSSC',
  version_conflict: 'CMSVC',
  invalid_version: 'CMSIV',
  no_draft: 'CMSND',
  entry_off_site: 'CMSOF',
  entry_initial_draft: 'CMSID',
  no_original: 'CMSNO',
  not_found: 'P0002',
}

/** The reason of each refusal code, so a refusal of one item reads as its reason. */
const REFUSALS: Record<string, CmsItemRefusal> = Object.fromEntries(
  Object.entries(REFUSAL_CODES).map(([reason, code]) => [code, reason as CmsItemRefusal]),
)

/** A refusal of one item as an error of the data layer, for a caller of one item (Edit Mode). */
export function itemRefusalError(reason: CmsItemRefusal, context: string): CmsDataError {
  return toCmsDataError({ code: REFUSAL_CODES[reason], message: reason, details: '', hint: '', name: 'PostgrestError' } as PostgrestError, context)
}

/** The refusal behind an error of a single-item call, or null when it was a failure. */
export function itemRefusalOf(error: unknown): CmsItemRefusal | null {
  const cause = error instanceof CmsDataError ? error.cause : error
  const code = cause && typeof cause === 'object' && 'code' in cause ? (cause as PostgrestError).code : undefined
  return typeof code === 'string' && Object.hasOwn(REFUSALS, code) ? REFUSALS[code]! : null
}

async function getAuthClient(request?: H3Event) {
  const { getSupabaseAuthClient } = await import('../supabase-auth')
  return getSupabaseAuthClient(request)
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const parts: T[][] = []

  for (let from = 0; from < items.length; from += size) {
    parts.push(items.slice(from, from + size))
  }

  return parts
}

type JsonObject = { [key: string]: Json | undefined }

function asObject(value: Json | undefined): JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}
}

function asString(value: Json | undefined): string | null {
  return typeof value === 'string' ? value : null
}

function toGaps(value: Json | undefined): CmsItemGaps[] {
  return (Array.isArray(value) ? value : []).map((entry) => {
    const gap = asObject(entry)
    return {
      locale: asString(gap.locale) ?? '',
      count: typeof gap.count === 'number' ? gap.count : 0,
      addresses: (Array.isArray(gap.addresses) ? gap.addresses : []).filter((address): address is string => typeof address === 'string'),
    }
  })
}

function toLocales(value: Json | undefined): CmsItemLocale[] {
  return (Array.isArray(value) ? value : []).map((entry) => {
    const row = asObject(entry)
    return {
      locale: asString(row.locale) ?? '',
      active: row.active === true,
      isDefault: row.isDefault === true,
      draftUpdatedAt: asString(row.draftUpdatedAt),
      draftBy: asString(row.draftBy),
      draftMine: row.draftMine === true,
      changes: typeof row.changes === 'number' ? row.changes : null,
      publishedAt: asString(row.publishedAt),
      otherChanges: row.otherChanges === true,
    }
  })
}

function toVersion(row: { revision: string, version_id: string | null, created_at: string, locales: string[] | null, legacy: boolean, author: string | null, source: string | null, current: boolean }): CmsItemVersion {
  return {
    revision: row.revision,
    versionId: row.version_id ?? null,
    createdAt: row.created_at,
    locales: row.locales ?? [],
    legacy: row.legacy === true,
    author: row.author ?? null,
    source: row.source ?? null,
    current: row.current === true,
  }
}

function toPreview(target: Json, value: Json): CmsItemPreview {
  const row = asObject(value)
  const kind = asString(row.kind)

  return {
    target: target as CmsItemTarget,
    kind: kind === 'page' || kind === 'texts' || kind === 'entry' ? kind : null,
    marker: asString(row.marker),
    live: row.live === true,
    archived: row.archived === true,
    originalPublished: row.originalPublished === true,
    openInEditor: row.openInEditor === true,
    openBy: asString(row.openBy),
    locales: toLocales(row.locales),
    gaps: toGaps(row.gaps),
    missing: toGaps(row.missing),
    blocked: (asString(row.blocked) ?? null) as CmsItemPreview['blocked'],
  }
}

export function createItemsRepository(request?: H3Event) {
  /**
   * Every item with a draft in any language (020-3), read page by page to the
   * end: a publication of "all changes" never stops at the first page.
   */
  async function drafts(): Promise<CmsItemDraft[]> {
    const client = await getAuthClient(request)
    const list: CmsItemDraft[] = []

    for (let page = 0; page < MAX_DRAFT_PAGES; page++) {
      const { data, error } = await client.rpc('cms_item_drafts', {
        page_limit: DRAFTS_PAGE,
        page_offset: list.length,
      })

      if (error) {
        throw toCmsDataError(error, 'Failed to load items with changes')
      }

      const rows = data ?? []

      list.push(...rows.map(row => ({
        target: row.target as CmsItemTarget,
        kind: row.kind as CmsItemDraft['kind'],
        label: row.label ?? null,
        entryType: row.entry_type ?? null,
        locales: row.locales ?? [],
        draftUpdatedAt: row.draft_updated_at,
        live: row.live === true,
      })))

      // The server says how many there are, whatever it cut from a page;
      // without a count, a page shorter than asked is the last.
      const total = Number(rows[0]?.total_count)

      if (rows.length === 0 || (Number.isFinite(total) ? list.length >= total : rows.length < DRAFTS_PAGE)) {
        return list
      }
    }

    // Past the guard: not a silent cut, an error.
    throw new CmsDataError('unknown', 'Too many items with changes to list')
  }

  /**
   * What a confirmation shows for each item (its marker to confirm with, the
   * drafts of every language, the gaps), in the order asked. Reads only.
   */
  async function preview(targets: CmsItemTarget[], schemaHash: string | null): Promise<CmsItemPreview[]> {
    const previews: CmsItemPreview[] = []

    for (const part of chunks(targets, PREVIEW_BATCH)) {
      const { data, error } = await (await getAuthClient(request)).rpc('cms_item_preview', {
        targets: part as unknown as Json,
        schema_hash: schemaHash as string,
      })

      if (error) {
        throw toCmsDataError(error, 'Failed to read what would be published')
      }

      previews.push(...(data ?? []).map(row => toPreview(row.target, row.preview)))
    }

    return previews
  }

  /**
   * Publishes the confirmed items; each says what happened. In requests of
   * `ITEMS_BATCH` (each its own transaction, each item atomic in it): a
   * request that fails stops the rest, and what was published before it stays
   * and is answered for (`interrupted` says what is known of the others).
   * Never throws for a failed request: a caller of many items must not lose
   * the results of the requests that went.
   */
  async function publish(items: CmsItemPublication[], schemaHash: string | null, source: CmsItemSource): Promise<CmsItemPublishOutcome> {
    const results: CmsItemPublishResult[] = []
    const parts = chunks(items, ITEMS_BATCH)

    for (const [index, part] of parts.entries()) {
      const interrupted = (error: CmsDataError, unknown: boolean): CmsItemPublishOutcome => ({
        results,
        interrupted: {
          error,
          failed: part.map(item => item.target),
          unknown,
          unsent: parts.slice(index + 1).flat().map(item => item.target),
        },
      })

      const client = await getAuthClient(request).catch((cause: unknown) => new CmsDataError('unknown', 'Failed to publish', { cause }))

      // No client: nothing of this request was sent.
      if (client instanceof CmsDataError) {
        return interrupted(client, false)
      }

      const answer = await client.rpc('cms_item_publish', {
        items: part as unknown as Json,
        schema_hash: schemaHash as string,
        source,
      }).then(response => response, (cause: unknown) => new CmsDataError('unknown', 'Failed to publish', { cause }))

      // Thrown, not answered: the request may have reached the server.
      if (answer instanceof CmsDataError) {
        return interrupted(answer, true)
      }

      const { data, error } = answer

      if (error) {
        // A code is the database's answer: the request's transaction rolled
        // back. No code: the answer was lost on the way (fetch failed, a
        // gateway), and the items may have gone.
        return interrupted(toCmsDataError(error, 'Failed to publish'), !error.code)
      }

      results.push(...(data ?? []).map((row) => {
        const details = asObject(row.details)
        return {
          target: row.target as CmsItemTarget,
          status: row.status as CmsItemPublishResult['status'],
          reason: (row.reason ?? null) as CmsItemRefusal | null,
          publishedAt: asString(details.publishedAt),
          locales: (Array.isArray(details.locales) ? details.locales : []).filter((code): code is string => typeof code === 'string'),
          gaps: toGaps(details.gaps),
        }
      }))
    }

    return { results, interrupted: null }
  }

  /** Drops the drafts of every language of the item. Returns the languages; refusals throw (see itemRefusalOf). */
  async function discard(
    target: CmsItemTarget,
    marker: string,
    options: { schemaHash: string | null, lockToken?: string | null, source: CmsItemSource },
  ): Promise<string[]> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_item_discard', {
      target: target as Json,
      marker,
      schema_hash: options.schemaHash as string,
      lock_token: (options.lockToken ?? null) as string,
      source: options.source,
    })

    if (error) {
      throw toCmsDataError(error, 'Failed to discard the drafts')
    }

    const locales = asObject(data).locales
    return (Array.isArray(locales) ? locales : []).filter((code): code is string => typeof code === 'string')
  }

  /**
   * A version back into the drafts of every language it holds (a revision
   * from before 020: its own language). Nothing goes on the site. Drafts there
   * are replaced only with `replaceDrafts`, otherwise `conflict`.
   */
  async function restore(
    target: CmsItemTarget,
    revisionId: string,
    marker: string,
    options: { schemaHash: string | null, replaceDrafts: boolean, lockToken?: string | null },
  ): Promise<{ restoredAt: string | null, locales: string[], legacy: boolean }> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_item_restore', {
      target: target as Json,
      revision: revisionId,
      marker,
      replace_drafts: options.replaceDrafts,
      schema_hash: options.schemaHash as string,
      lock_token: (options.lockToken ?? null) as string,
    })

    if (error) {
      throw toCmsDataError(error, 'Failed to restore a version')
    }

    const result = asObject(data)
    return {
      restoredAt: asString(result.restoredAt),
      locales: (Array.isArray(result.locales) ? result.locales : []).filter((code): code is string => typeof code === 'string'),
      legacy: result.legacy === true,
    }
  }

  /**
   * Puts an entry taken off the site back as it was published (drafts stay
   * drafts), confirmed with its marker (from Archive or a preview): `changed`
   * when it changed since, `incomplete` when an active language lacks its
   * texts on the site.
   */
  async function unarchive(target: CmsItemTarget, schemaHash: string | null, marker: string): Promise<void> {
    const { error } = await (await getAuthClient(request)).rpc('cms_item_unarchive', {
      target: target as Json,
      marker: marker as string,
      schema_hash: schemaHash as string,
    })

    if (error) {
      throw toCmsDataError(error, 'Failed to put the entry back on the site')
    }
  }

  /** The names of items, in requests of PREVIEW_BATCH: an entry by its title, a page or site texts by their key. */
  async function labels(targets: CmsItemTarget[]): Promise<Array<{ target: CmsItemTarget, label: string | null }>> {
    const result: Array<{ target: CmsItemTarget, label: string | null }> = []

    for (const part of chunks(targets, PREVIEW_BATCH)) {
      const { data, error } = await (await getAuthClient(request)).rpc('cms_item_labels', { targets: part as unknown as Json })

      if (error) {
        throw toCmsDataError(error, 'Failed to read the names of items')
      }

      result.push(...(data ?? []).map(row => ({ target: row.target as CmsItemTarget, label: row.label ?? null })))
    }

    return result
  }

  /**
   * A page of the history of an item, newest first, after `after` (the last
   * row shown: its time and revision — equal times never skip or repeat a row).
   */
  async function versions(target: CmsItemTarget, after: Pick<CmsItemVersion, 'createdAt' | 'revision'> | null = null, limit = VERSIONS_PAGE): Promise<{ versions: CmsItemVersion[], total: number }> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_item_versions', {
      target: target as unknown as Json,
      page_limit: limit,
      before_at: after?.createdAt,
      before_revision: after?.revision,
    })

    if (error) {
      throw toCmsDataError(error, 'Failed to load the history')
    }

    const rows = data ?? []
    return { versions: rows.map(row => toVersion(row as never)), total: Number(rows[0]?.total_count ?? 0) }
  }

  /** The row of the history a revision belongs to (a link from Activity); null: not this item's, or gone. */
  async function versionOf(target: CmsItemTarget, revision: string): Promise<CmsItemVersion | null> {
    if (!UUID_PATTERN.test(revision)) {
      return null
    }

    const { data, error } = await (await getAuthClient(request)).rpc('cms_item_version_of', {
      target: target as unknown as Json,
      of_revision: revision,
    })

    if (error) {
      throw toCmsDataError(error, 'Failed to load a version')
    }

    const [row] = data ?? []
    return row ? toVersion(row as never) : null
  }

  return { drafts, preview, publish, discard, restore, unarchive, labels, versions, versionOf }
}
