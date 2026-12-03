import { cmsSchema } from '#cms/schema'
import { createError, defineEventHandler, setResponseHeader } from 'h3'
import { getAuthUser, getSupabaseAuthClient } from '../../../../app/data/supabase-auth'
import { syncCmsSchema } from '../../../cms/schema-store'

/**
 * POST /api/cms/schema/sync (010c-1, C-121): writes the declarations of this
 * build (cms.content.ts fields, cms.texts.ts keys) into `cms_schema`. The
 * admin calls it when the stored hash or build differs from its own.
 *
 * The spec comes from this server's bundle (`#cms/schema`), never from the
 * request: the body is ignored. A signed-in CMS user with pages.edit (checked
 * by cms_can() under the user's session, C-20). Without the secret key the
 * answer is 503 `schema_sync_unavailable`: text writes of entries and site
 * texts stay refused (fail closed). An older build gets `stale_build` and
 * changes nothing.
 */
export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'private, no-store')

  const user = await getAuthUser(event)

  if (!user) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  }

  const client = getSupabaseAuthClient(event)
  const { data: allowed, error } = await client.rpc('cms_can', { requested: 'pages.edit' })

  if (error || allowed !== true) {
    throw createError({ statusCode: 403, statusMessage: 'Forbidden' })
  }

  const status = await syncCmsSchema(cmsSchema)

  if (status === null) {
    throw createError({ statusCode: 503, statusMessage: 'schema_sync_unavailable' })
  }

  return { status, hash: cmsSchema.hash, buildId: cmsSchema.buildId }
})
