import { cmsSchema } from '#cms/schema'
import type { createTextsDocumentsRepository } from '../data/repositories/texts-documents.repository'

/**
 * Whether the database judges texts by the declarations of this build
 * (010c-1, MASTER_PLAN C-121), syncing them once per build in this tab:
 *   - `ready`: the stored hash and build are this build's (or it just synced);
 *   - `unavailable`: the server has no secret key, so entries and site texts
 *     are read-only (fail closed); pages work;
 *   - `stale`: a newer deployment holds the schema, this tab is older: reload.
 * The check compares the build too, not only the hash: a newer build with the
 * same schema still moves the marker (C-121). The answer is remembered for the
 * tab, so the screen does not ask twice; an export asks again (`fresh`): it
 * must not leave texts out on the strength of an answer from before another
 * deployment synced.
 */
export type AdminSchemaStatus = 'ready' | 'unavailable' | 'stale'

let ensured: { buildId: string, promise: Promise<AdminSchemaStatus> } | null = null

export function ensureCmsSchema(
  repository: ReturnType<typeof createTextsDocumentsRepository>,
  options: { fresh?: boolean } = {},
): Promise<AdminSchemaStatus> {
  if (!options.fresh && ensured?.buildId === cmsSchema.buildId) {
    return ensured.promise
  }

  const promise = (async (): Promise<AdminSchemaStatus> => {
    const state = await repository.schemaState()

    if (state && state.hash === cmsSchema.hash && state.buildId === cmsSchema.buildId) {
      return 'ready'
    }

    const result = await repository.syncSchema()

    if (result.status === 'unavailable') {
      return 'unavailable'
    }

    return result.status === 'stale_build' ? 'stale' : 'ready'
  })()

  ensured = { buildId: cmsSchema.buildId, promise }
  // A failure is not remembered: the next screen tries again.
  promise.catch(() => {
    ensured = null
  })

  return promise
}

/** The hash of this build's declarations, sent with every write that depends on them. */
export const cmsSchemaHash = cmsSchema.hash
