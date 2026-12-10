import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CmsDataError } from '../app/data/errors'

// Edit Mode and the entry dialog publish an entry only by the deployed schema
// (C-121, 020-1). Before the preview of an entry the schema of this build is
// ensured with the one mechanism of the Texts screen (020-8): read the stored
// state, sync only when it differs, remember the answer for the tab.

vi.mock('#cms/config', () => ({ cmsConfig: { defaultLocale: 'en' } }))
vi.mock('#cms/schema', () => ({ cmsSchema: { buildId: 'build-1', builtAt: '2026-12-02T00:00:00.000Z', hash: 'hash-1' } }))

const texts = {
  schemaState: vi.fn(async (): Promise<{ hash: string, buildId: string, builtAt: string } | null> => null),
  syncSchema: vi.fn(async (): Promise<{ status: string }> => ({ status: 'created' })),
}
const items = {
  preview: vi.fn(async (targets: unknown[]): Promise<unknown[]> => targets.map(target => ({ target, marker: 'm', blocked: null }))),
}

vi.mock('../app/data/repositories/pages.repository', () => ({ createPagesRepository: () => ({}) }))
vi.mock('../app/data/repositories/entries.repository', () => ({ createEntriesRepository: () => ({}) }))
vi.mock('../app/data/repositories/field-discovery.repository', () => ({ createFieldDiscoveryRepository: () => ({}) }))
vi.mock('../app/data/repositories/texts-documents.repository', () => ({ createTextsDocumentsRepository: () => texts }))
vi.mock('../app/data/repositories/items.repository', async importOriginal => ({
  ...await importOriginal<typeof import('../app/data/repositories/items.repository')>(),
  createItemsRepository: () => items,
}))

const current = { hash: 'hash-1', buildId: 'build-1', builtAt: '2026-12-02T00:00:00.000Z' }

/** A fresh tab: the module that remembers the answer is loaded again. */
async function openTab(kind: 'page' | 'entry' = 'entry') {
  vi.resetModules()
  const { createDocumentRepository } = await import('../app/editor/document-repository')
  const documents = createDocumentRepository({ bootstrapLocale: 'en' })

  if (kind === 'entry') {
    documents.edit({ kind: 'entry', type: 'post', requireSlug: true })
  }

  return documents.repository
}

beforeEach(() => {
  vi.clearAllMocks()
  texts.schemaState.mockResolvedValue(null)
  texts.syncSchema.mockResolvedValue({ status: 'created' })
})

describe('the schema before the preview of an entry', () => {
  it('a database without this build\'s schema is synced before the first preview, without the Texts screen', async () => {
    const repository = await openTab()

    await expect(repository.preview('e1')).resolves.toMatchObject({ marker: 'm' })
    expect(texts.syncSchema).toHaveBeenCalledTimes(1)
    expect(texts.syncSchema.mock.invocationCallOrder[0]).toBeLessThan(items.preview.mock.invocationCallOrder[0]!)
    expect(items.preview).toHaveBeenCalledWith([{ entry: 'e1', type: 'post' }], 'hash-1')
  })

  it('a current schema is not synced, and the answer is remembered for the tab', async () => {
    texts.schemaState.mockResolvedValue(current)
    const repository = await openTab()

    await repository.preview('e1')
    await repository.preview('e1')
    expect(texts.schemaState).toHaveBeenCalledTimes(1)
    expect(texts.syncSchema).not.toHaveBeenCalled()
    expect(items.preview).toHaveBeenCalledTimes(2)
  })

  it('a page needs no schema: nothing is read or synced', async () => {
    const repository = await openTab('page')

    await repository.preview('home')
    expect(texts.schemaState).not.toHaveBeenCalled()
    expect(texts.syncSchema).not.toHaveBeenCalled()
    expect(items.preview).toHaveBeenCalledWith([{ page: 'home' }], 'hash-1')
  })

  it('a failed sync stops before the preview with its own error', async () => {
    texts.syncSchema.mockRejectedValue(new CmsDataError('unknown', 'boom'))
    const repository = await openTab()

    await expect(repository.preview('e1')).rejects.toMatchObject({ code: 'schema_sync' })
    expect(items.preview).not.toHaveBeenCalled()
  })

  it('a failure is not remembered: the next Publish tries again', async () => {
    texts.syncSchema.mockRejectedValueOnce(new CmsDataError('unknown', 'boom'))
    const repository = await openTab()

    await expect(repository.preview('e1')).rejects.toMatchObject({ code: 'schema_sync' })
    await expect(repository.preview('e1')).resolves.toMatchObject({ marker: 'm' })
    expect(texts.syncSchema).toHaveBeenCalledTimes(2)
  })

  it('without the secret key the preview is read as before: the server decides', async () => {
    texts.syncSchema.mockResolvedValue({ status: 'unavailable' })
    const repository = await openTab()

    await expect(repository.preview('e1')).resolves.toMatchObject({ marker: 'm' })
    expect(items.preview).toHaveBeenCalledTimes(1)
  })

  it('a schema changed since the answer the tab remembers: checked once more, then the preview read again', async () => {
    texts.schemaState.mockResolvedValue(current)
    const repository = await openTab()
    await repository.preview('e1')

    // Another deployment wrote its schema: the server's preview says `schema`.
    items.preview.mockImplementationOnce(async targets => targets.map(target => ({ target, marker: 'm', blocked: 'schema' })))
    texts.schemaState.mockResolvedValueOnce({ ...current, hash: 'hash-2', buildId: 'build-2' })

    await expect(repository.preview('e1')).resolves.toMatchObject({ blocked: null })
    expect(texts.schemaState).toHaveBeenCalledTimes(2)
    expect(texts.syncSchema).toHaveBeenCalledTimes(1)
    expect(items.preview).toHaveBeenCalledTimes(3)
  })

  it('still `schema` after the second look (an older tab): the preview says so, nothing loops', async () => {
    texts.schemaState.mockResolvedValue(current)
    items.preview.mockImplementation(async targets => targets.map(target => ({ target, marker: 'm', blocked: 'schema' })))
    const repository = await openTab()

    await expect(repository.preview('e1')).resolves.toMatchObject({ blocked: 'schema' })
    expect(items.preview).toHaveBeenCalledTimes(2)
    items.preview.mockImplementation(async targets => targets.map(target => ({ target, marker: 'm', blocked: null })))
  })
})
