import { cmsSchema } from '#cms/schema'
import { ensureCmsSchema } from '../admin/schema-sync'
import { CmsDataError } from '../data/errors'
import { createEntriesRepository } from '../data/repositories/entries.repository'
import { createFieldDiscoveryRepository } from '../data/repositories/field-discovery.repository'
import { createItemsRepository, itemRefusalError, type CmsItemPreview, type CmsItemTarget } from '../data/repositories/items.repository'
import { createPagesRepository } from '../data/repositories/pages.repository'
import { createTextsDocumentsRepository } from '../data/repositories/texts-documents.repository'
import type { EditorRepository } from './engine'

/** What the Engine of one Edit Mode session edits: a page, or an entry of a type (014). */
export type EditedDocument =
  | { kind: 'page' }
  | { kind: 'entry', type: string, requireSlug: boolean }

/**
 * The repository of the edited document, behind the one contract the Engine
 * knows (C-60). Edit Mode learns what it edits only when the Client page binds
 * (useCmsPage or useCmsEntry, before the Engine loads), so the target is set
 * then; the key the Engine passes is the page key or the entry id.
 */
export function createDocumentRepository(options: { bootstrapLocale: string }) {
  const pages = createPagesRepository(undefined, options)
  const entries = createEntriesRepository(undefined, options)
  const discovery = createFieldDiscoveryRepository()
  const items = createItemsRepository()
  const texts = createTextsDocumentsRepository()
  let target: EditedDocument = { kind: 'page' }

  /**
   * An entry is judged by the deployed schema (C-121, 020-1): before its
   * preview the schema of this build must be in the database. The one
   * mechanism of the Texts screen (`ensureCmsSchema`): read the stored state,
   * sync only when it differs, remember the answer for the tab. The server
   * writes the declarations of its own bundle, never the request's, and an
   * older build cannot replace a newer one (`stale_build`). Without the secret
   * key nothing is synced and the server answers as before.
   */
  async function ensureSchema(fresh = false) {
    try {
      await ensureCmsSchema(texts, { fresh })
    } catch (cause) {
      throw new CmsDataError('schema_sync', 'Failed to update the schema of the site', { cause })
    }
  }

  async function readPreview(key: string): Promise<CmsItemPreview | undefined> {
    const [preview] = await items.preview([item(key)], cmsSchema.hash)
    return preview
  }

  function entry(): { type: string, requireSlug: boolean } | null {
    return target.kind === 'entry' ? target : null
  }

  /** The item behind the key the Engine passes (020): publication is per item, in every language. */
  function item(key: string): CmsItemTarget {
    const bound = entry()
    return bound ? { entry: key, type: bound.type } : { page: key }
  }

  const repository: EditorRepository = {
    getEditable: (key, locale) => {
      const bound = entry()
      return bound ? entries.getEditable(bound.type, key, locale) : pages.getEditable(key, locale)
    },
    getLocaleStates: (key) => {
      const bound = entry()
      return bound ? entries.getLocaleStates(bound.type, key) : pages.getLocaleStates(key)
    },
    // A page records its fields by address; an entry, the patterns of its
    // type (010c-2): labels for every entry of the type, metadata only. A tab
    // older than the synced deployment writes nothing (`stale_build`); its
    // editing is not affected.
    registerFields: async (key, editPath, fields) => {
      const bound = entry()
      const build = { id: cmsSchema.buildId, builtAt: cmsSchema.builtAt }
      await (bound
        ? discovery.register({ type: bound.type }, null, build, fields)
        : discovery.register({ page: key }, editPath, build, fields))
    },
    saveDraft: (key, locale, content, lockToken) => {
      const bound = entry()
      return bound ? entries.saveDraft(bound.type, key, locale, content, lockToken) : pages.saveDraft(key, locale, content, lockToken)
    },
    // Publish and Restore confirm with this preview's marker; a schema that
    // changes after it refuses them (`schema`), and a new preview is asked for.
    preview: async (key) => {
      const bound = entry()

      if (bound) {
        await ensureSchema()
      }

      let preview = await readPreview(key)

      // The answer remembered for the tab may be older than the database
      // (another deployment synced since): look once more, then read again.
      if (bound && preview?.blocked === 'schema') {
        await ensureSchema(true)
        preview = await readPreview(key)
      }

      if (!preview) {
        throw itemRefusalError('not_found', 'Failed to read what would be published')
      }

      return preview
    },
    // Whether an entry needs an address is the deployed schema's to say (`route`), on the server.
    publish: async (key, lockToken, confirm) => {
      const { results: [result], interrupted } = await items.publish([{ target: item(key), ...confirm, lockToken }], cmsSchema.hash, 'editor')

      // One item, one request: a failed request is a failure of it.
      if (interrupted) {
        throw interrupted.error
      }

      if (!result) {
        throw itemRefusalError('not_found', 'Failed to publish')
      }

      return result
    },
    restore: async (key, revisionId, lockToken, confirm) => {
      await items.restore(item(key), revisionId, confirm.marker, { schemaHash: cmsSchema.hash, replaceDrafts: confirm.replaceDrafts, lockToken })
    },
    listVersions: (key, after) => items.versions(item(key), after),
    versionOf: (key, revision) => items.versionOf(item(key), revision),
    remove: (key, lockToken) => {
      const bound = entry()
      return bound ? entries.remove(bound.type, key, lockToken) : Promise.reject(new Error('A page cannot be deleted'))
    },
    takeOff: (key, lockToken) => {
      const bound = entry()
      return bound ? entries.takeOff(bound.type, key, lockToken).then(() => undefined) : Promise.reject(new Error('A page cannot be taken off the site'))
    },
    acquireLock: (key) => {
      const bound = entry()
      return bound ? entries.acquireLock(bound.type, key) : pages.acquireLock(key)
    },
    heartbeatLock: (key, lockToken) => {
      const bound = entry()
      return bound ? entries.heartbeatLock(bound.type, key, lockToken) : pages.heartbeatLock(key, lockToken)
    },
    releaseLock: (key, lockToken) => {
      const bound = entry()
      return bound ? entries.releaseLock(bound.type, key, lockToken) : pages.releaseLock(key, lockToken)
    },
    forceUnlock: (key) => {
      const bound = entry()
      return bound ? entries.forceUnlock(bound.type, key) : pages.forceUnlock(key)
    },
    getLockStatus: (key) => {
      const bound = entry()
      return bound ? entries.getLockStatus(bound.type, key) : pages.getLockStatus(key)
    },
    // Prepared in setup, before the page binds: both, so either release works.
    prepareUnloadRelease: async () => {
      await Promise.all([pages.prepareUnloadRelease(), entries.prepareUnloadRelease()])
    },
    releaseLockOnUnload: (key, lockToken) => {
      const bound = entry()

      if (bound) {
        entries.releaseLockOnUnload(bound.type, key, lockToken)
      } else {
        pages.releaseLockOnUnload(key, lockToken)
      }
    },
  }

  return {
    repository,
    entries,
    /** What the session edits; set by the first binding, before the Engine loads. */
    edit(document: EditedDocument) {
      target = document
    },
    edited: (): EditedDocument => target,
  }
}
