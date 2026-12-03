import type { H3Event } from 'h3'
import type { Json } from '../database.types'
import { toCmsDataError } from '../supabase'
import type { CmsPageFieldRegistration } from './pages.repository'

/**
 * Field registry and its discovery (010c-2, MASTER_PLAN C-123). Edit Mode
 * records the fields it sees; the admin scans pages and types with a route in
 * a hidden iframe, so the Texts screen and CSV know their fields without
 * someone opening each in Edit Mode. Writes the registry and the scan state
 * only, never content.
 */

/** What is scanned: a page by key, or a type with a route (its patterns). */
export type CmsFieldsTarget = { page: string } | { type: string }

/** Why a scan gave up after its retries. */
export type CmsDiscoveryFailure = 'timeout' | 'load' | 'unbound' | 'blocked' | 'save'

export type CmsDiscoveryClaim =
  | { status: 'claimed', token: string, entry?: { id: string, slug?: string } }
  | { status: 'fresh' }
  | { status: 'busy', until: string }
  | { status: 'empty' }
  | { status: 'stale_build' }

/**
 * The deployment a write comes from (`cmsSchema.buildId` / `builtAt`). The
 * server refuses a write older than the synced schema (C-121 order), so a tab
 * left open across a deploy does not overwrite newer metadata: `stale_build`.
 */
export interface CmsBuildMarker {
  id: string
  builtAt: string
}

/**
 * `saved`: current for the build (and the content of a page); `changed`: the
 * page changed during the scan, saved but still stale; `superseded`: Edit Mode
 * wrote meanwhile, nothing written; `stale_scan`: the lease is no longer this
 * scan's; `stale_build`: a newer deployment synced meanwhile, nothing written.
 */
export type CmsDiscoverySave = 'saved' | 'changed' | 'superseded' | 'stale_scan' | 'stale_build'

export type CmsDiscoveryStatus = 'new' | 'fresh' | 'stale' | 'failed' | 'scanning'

export interface CmsDiscoveryState {
  target: CmsFieldsTarget
  status: CmsDiscoveryStatus
  error: CmsDiscoveryFailure | null
  /** Fields of a page the last registry write did not see. */
  unconfirmed: number
  fields: number
}

/**
 * A field of a type with a route: `*` stands for the id of a collection item.
 * Only what the code declares; no text of an entry (010c-2).
 */
export interface CmsTypeFieldPattern {
  pattern: string
  kind: string
  label: string | null
  position: number | null
  tag: string | null
}

async function getAuthClient(request?: H3Event) {
  const { getSupabaseAuthClient } = await import('../supabase-auth')
  return getSupabaseAuthClient(request)
}

function describe(target: CmsFieldsTarget): string {
  return 'page' in target ? `page "${target.page}"` : `type "${target.type}"`
}

export function createFieldDiscoveryRepository(request?: H3Event) {
  /**
   * Records the fields Edit Mode sees (default language), merged with what is
   * known. For a type, `fields` are patterns. `stale_build`: nothing written,
   * the tab runs older code than the synced schema.
   */
  async function register(
    target: CmsFieldsTarget,
    editPath: string | null,
    build: CmsBuildMarker,
    fields: CmsPageFieldRegistration[],
  ): Promise<'saved' | 'stale_build'> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_fields_register', {
      target: target as Json,
      edit_path: editPath as string,
      build_id: build.id,
      built_at: build.builtAt,
      fields: fields as unknown as Json,
    })

    if (error) {
      throw toCmsDataError(error, `Failed to register the fields of ${describe(target)}`)
    }

    return data === 'stale_build' ? 'stale_build' : 'saved'
  }

  /** Starts a scan; `previousToken` renews this scan's own lease for a retry. */
  async function claim(
    target: CmsFieldsTarget,
    build: CmsBuildMarker,
    options: { force?: boolean, previousToken?: string | null } = {},
  ): Promise<CmsDiscoveryClaim> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_fields_discover_claim', {
      target: target as Json,
      build_id: build.id,
      built_at: build.builtAt,
      force: options.force ?? false,
      previous_token: (options.previousToken ?? null) as string,
    })

    if (error) {
      throw toCmsDataError(error, `Failed to start a scan of ${describe(target)}`)
    }

    return data as unknown as CmsDiscoveryClaim
  }

  async function save(
    target: CmsFieldsTarget,
    token: string,
    build: CmsBuildMarker,
    editPath: string | null,
    fields: CmsPageFieldRegistration[],
  ): Promise<CmsDiscoverySave> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_fields_discover_save', {
      target: target as Json,
      token,
      build_id: build.id,
      built_at: build.builtAt,
      edit_path: editPath as string,
      fields: fields as unknown as Json,
    })

    if (error) {
      throw toCmsDataError(error, `Failed to save the fields of ${describe(target)}`)
    }

    return data as CmsDiscoverySave
  }

  /** Records that a scan gave up; false when its lease is gone. */
  async function fail(target: CmsFieldsTarget, token: string, reason: CmsDiscoveryFailure): Promise<boolean> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_fields_discover_fail', {
      target: target as Json,
      token,
      reason,
    })

    if (error) {
      throw toCmsDataError(error, `Failed to record a failed scan of ${describe(target)}`)
    }

    return data === true
  }

  /** Removes the unconfirmed fields of a page from the registry; content is not touched. */
  async function prune(page: string): Promise<number> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_fields_prune', { target: { page } })

    if (error) {
      throw toCmsDataError(error, `Failed to remove unconfirmed fields of page "${page}"`)
    }

    return data ?? 0
  }

  /** Discovery state of every page and type the database knows, for this build. */
  async function state(buildId: string): Promise<CmsDiscoveryState[]> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_fields_discovery', { build_id: buildId })

    if (error) {
      throw toCmsDataError(error, 'Failed to load the field discovery state')
    }

    return (data ?? []).map(row => ({
      target: row.scope === 'type' ? { type: row.key } : { page: row.key },
      status: row.status as CmsDiscoveryStatus,
      error: (row.error as CmsDiscoveryFailure | null) ?? null,
      unconfirmed: row.unconfirmed ?? 0,
      fields: row.fields ?? 0,
    }))
  }

  /** Field patterns of a type with a route, in page order. */
  async function typeFields(type: string): Promise<CmsTypeFieldPattern[]> {
    const { data, error } = await (await getAuthClient(request))
      .from('cms_entry_type_fields')
      .select('pattern, kind, label, position, tag')
      .eq('type', type)
      .order('position', { ascending: true, nullsFirst: false })
      .order('pattern')

    if (error) {
      throw toCmsDataError(error, `Failed to load the fields of type "${type}"`)
    }

    return (data ?? []).map(row => ({
      pattern: row.pattern,
      kind: row.kind,
      label: row.label,
      position: row.position,
      tag: row.tag,
    }))
  }

  return { register, claim, save, fail, prune, state, typeFields }
}
