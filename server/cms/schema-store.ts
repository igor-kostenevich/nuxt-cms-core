import type { CmsSchemaSpec } from '../../src/schema'
import { getCmsServiceClient } from './supabase'

/**
 * Writes the declarations of this build into `cms_schema` (010c-1, C-121).
 * Server-only adapter: the only code besides form-store that uses the secret
 * key; the RPC is executable by `service_role` alone, so no client can write
 * the whitelist of text writes.
 */

export type CmsSchemaSyncStatus = 'created' | 'updated' | 'marker' | 'same' | 'stale_build'

export interface CmsBuildSchema {
  spec: CmsSchemaSpec
  hash: string
  buildId: string
  builtAt: string
}

/** Null when the server has no secret key: the caller answers "unavailable". */
export async function syncCmsSchema(schema: CmsBuildSchema): Promise<CmsSchemaSyncStatus | null> {
  const client = getCmsServiceClient()

  if (!client) {
    return null
  }

  const { data, error } = await client.rpc('cms_schema_sync', {
    next_spec: schema.spec as never,
    next_hash: schema.hash,
    next_build_id: schema.buildId,
    next_built_at: schema.builtAt,
  })

  if (error) {
    throw new Error(`cms_schema_sync failed: ${error.message}`)
  }

  return data as CmsSchemaSyncStatus
}
