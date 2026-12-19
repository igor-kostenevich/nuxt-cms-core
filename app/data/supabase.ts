import { createClient, type PostgrestError, type SupabaseClient } from '@supabase/supabase-js'
import { useRuntimeConfig } from '#imports'
import type { Database } from './database.types'
import { CmsDataError, type CmsDataErrorCode } from './errors'

/**
 * Anonymous Supabase client for public reads.
 *
 * Session-aware access lives in `supabase-auth.ts`. These two files are the
 * only modules allowed to import the Supabase SDK. Everything above them works
 * with repositories, domain types and CmsDataError.
 */

let client: SupabaseClient<Database> | undefined

export function readSupabasePublicConfig(): { url: string, key: string } {
  const { supabaseUrl, supabaseKey } = useRuntimeConfig().public.cms

  if (!supabaseUrl || !supabaseKey) {
    throw new CmsDataError(
      'unknown',
      'CMS Core has no backend connection. Set SUPABASE_URL and SUPABASE_KEY in .env, '
      + 'or NUXT_PUBLIC_CMS_SUPABASE_URL and NUXT_PUBLIC_CMS_SUPABASE_KEY at runtime.',
    )
  }

  return { url: supabaseUrl, key: supabaseKey }
}

export function getSupabaseClient(): SupabaseClient<Database> {
  if (client) {
    return client
  }

  const { url, key } = readSupabasePublicConfig()

  // Public reads stay anonymous even when a CMS session cookie exists.
  // Attaching that session here would pull auth into the public bundle and
  // turn every public request into the `authenticated` role.
  client = createClient<Database>(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      // The session client uses the default key. A shared key makes GoTrue
      // treat these as two managers of one session.
      storageKey: 'cms-public',
    },
  })

  return client
}

/**
 * PostgREST and Postgres codes the Core reaches. The `CMS..` codes are raised
 * by the page editing functions (migration cms_page_drafts).
 */
const ERROR_CODES: Record<string, CmsDataErrorCode> = {
  PGRST116: 'not_found',
  P0002: 'not_found',
  '42501': 'permission_denied',
  // 023: no valid JWT (malformed, bad signature — 301; expired — 303), not an
  // RLS refusal. Checked on PostgREST v16.1 (docs/implementation/023-account.md, S-4).
  PGRST301: 'auth_rejected',
  PGRST303: 'auth_rejected',
  // 023: answered in the browser, never sent — the token of this admin tab
  // belongs to another account now (session-guard.ts).
  CMSSW: 'auth_rejected',
  '23514': 'validation',
  '23502': 'validation',
  // Foreign key: e.g. a Brand media id that does not exist.
  '23503': 'validation',
  CMSCF: 'conflict',
  CMSLK: 'locked',
  CMSLL: 'lock_lost',
  // 014: media in use cannot be deleted; an entry address is taken.
  CMSMU: 'media_in_use',
  CMSSL: 'slug_taken',
  // 014: an entry on the site is taken off it before it is deleted.
  CMSEL: 'entry_live',
  // 010c: the schema of the site changed (a new deployment); sync and reload.
  CMSSC: 'schema_changed',
  // 020: publication of an item. The item changed since it was confirmed; a
  // publication (or a language going live) would leave texts untranslated.
  CMSCH: 'changed',
  CMSIG: 'incomplete',
  CMSVC: 'conflict',
  CMSIV: 'validation',
  CMSND: 'not_found',
  CMSOC: 'validation',
  CMSOF: 'validation',
  CMSID: 'validation',
  CMSNO: 'validation',
  CMSSR: 'validation',
  // 015: the team. The last active owner, one's own access, a member invited
  // again, too many invitations, a waiting member. (CMSIN, an invitation no
  // longer valid, reaches only the server routes: they answer with a reason.)
  CMSLO: 'last_owner',
  CMSSE: 'self',
  CMSAM: 'already_member',
  CMSRL: 'rate_limited',
  CMSST: 'wrong_state',
}

/**
 * Storage answers a refused session token with the same 400 / "403" as an RLS
 * refusal; only the text tells them apart (storage-api v1.69, 023 S-4). An
 * unknown wording stays `permission_denied`, as before 023.
 */
const STORAGE_JWT_REFUSAL = /"exp" claim|signature verification failed|Invalid Compact JWS|jwt expired|invalid jwt/i

export function isStorageJwtRefusal(message: string): boolean {
  return STORAGE_JWT_REFUSAL.test(message)
}

function toErrorCode(code: string): CmsDataErrorCode {
  return (Object.hasOwn(ERROR_CODES, code) ? ERROR_CODES[code] : undefined) ?? 'unknown'
}

export function toCmsDataError(error: PostgrestError, context: string): CmsDataError {
  return new CmsDataError(toErrorCode(error.code), `${context}: ${error.message}`, {
    cause: error,
  })
}
