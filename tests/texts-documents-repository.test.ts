import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTextsDocumentsRepository } from '../app/data/repositories/texts-documents.repository'

vi.mock('#imports', () => ({ useRuntimeConfig: vi.fn() }))

const rpcCalls: [string, unknown][] = []
let response: { data: unknown, error: unknown }

const client = {
  rpc(name: string, args: unknown) {
    rpcCalls.push([name, args])
    return Promise.resolve(response)
  },
  from() {
    const builder: Record<string, unknown> = {
      select: () => builder,
      maybeSingle: () => Promise.resolve(response),
    }
    return builder
  },
}

vi.mock('../app/data/supabase-auth', () => ({ getSupabaseAuthClient: () => client }))

// The test environment auto-imports `$fetch` from ofetch, so mock the module.
const fetchMock = vi.hoisted(() => Object.assign(vi.fn(), { create: () => fetchMock }))

vi.mock('ofetch', async (importOriginal) => {
  const original = await importOriginal<typeof import('ofetch')>()
  return { ...original, $fetch: fetchMock }
})

function postgrestError(code: string) {
  return { code, message: code, details: '', hint: '' }
}

beforeEach(() => {
  rpcCalls.length = 0
  fetchMock.mockReset()
})

describe('TextsDocumentsRepository (010c-1)', () => {
  it('writes texts with expected values and the schema hash', async () => {
    response = { data: { updatedAt: '2026-12-01T10:00:00.123456+00:00', conflicts: [] }, error: null }

    await expect(createTextsDocumentsRepository().set(
      { texts: 'nav' }, 'uk', { 'nav.home': 'Головна' },
      { expected: { 'nav.home': null }, schemaHash: 'h' },
    )).resolves.toEqual({ updatedAt: '2026-12-01T10:00:00.123456+00:00', conflicts: [] })

    expect(rpcCalls).toEqual([['cms_texts_set', {
      target: { texts: 'nav' },
      target_locale: 'uk',
      entries: { 'nav.home': 'Головна' },
      expected: { 'nav.home': null },
      schema_hash: 'h',
    }]])
  })

  it('returns conflicts instead of throwing: nothing was written', async () => {
    response = { data: { updatedAt: null, conflicts: ['nav.home'] }, error: null }

    await expect(createTextsDocumentsRepository().set({ page: 'home' }, 'en', { 'hero.title': 'x' }, { schemaHash: null }))
      .resolves.toEqual({ updatedAt: null, conflicts: ['nav.home'] })
    expect((rpcCalls[0]![1] as { expected: unknown }).expected).toBeNull()
  })

  it.each([
    ['CMSLK', 'locked'],
    ['CMSSC', 'schema_changed'],
    ['23514', 'validation'],
  ])('maps %s to %s', async (code, mapped) => {
    response = { data: null, error: postgrestError(code) }

    await expect(createTextsDocumentsRepository().set({ page: 'home' }, 'en', {}, { schemaHash: 'h' }))
      .rejects.toMatchObject({ code: mapped })
  })

  // The marker is compared in SQL to the microsecond: it must reach the RPC unchanged.
  it('publishes with the draft time exactly as read and reports each document', async () => {
    response = {
      data: [
        { target: { page: 'home' }, status: 'published', reason: null },
        { target: { entry: 'e1', type: 'post' }, status: 'skipped', reason: 'other_changes' },
      ],
      error: null,
    }
    const items = [
      { target: { page: 'home' }, draftUpdatedAt: '2026-12-01T10:00:00.000001+00:00' },
      { target: { entry: 'e1', type: 'post' }, draftUpdatedAt: '2026-12-01T10:00:00.5+00:00' },
    ]

    await expect(createTextsDocumentsRepository().publish('uk', items, 'h')).resolves.toEqual([
      { target: { page: 'home' }, status: 'published', reason: null },
      { target: { entry: 'e1', type: 'post' }, status: 'skipped', reason: 'other_changes' },
    ])
    expect(rpcCalls).toEqual([['cms_texts_publish', { target_locale: 'uk', items, schema_hash: 'h' }]])
  })

  it('discards through its own RPC', async () => {
    response = { data: [{ target: { texts: 'nav' }, status: 'discarded', reason: null }], error: null }

    await expect(createTextsDocumentsRepository().discard('en', [{ target: { texts: 'nav' }, draftUpdatedAt: 't' }], 'h'))
      .resolves.toEqual([{ target: { texts: 'nav' }, status: 'discarded', reason: null }])
    expect(rpcCalls[0]![0]).toBe('cms_texts_discard')
  })

  it('lists drafts with the marker as a string and the reasons', async () => {
    response = {
      data: [{
        target: { texts: 'nav' }, kind: 'texts', label: 'nav', entry_type: null,
        draft_updated_at: '2026-12-01 10:00:00.123456+00', publish_reason: 'permission', discard_reason: null,
      }],
      error: null,
    }

    await expect(createTextsDocumentsRepository().drafts('en', 'h')).resolves.toEqual([{
      target: { texts: 'nav' }, kind: 'texts', label: 'nav', entryType: null,
      draftUpdatedAt: '2026-12-01 10:00:00.123456+00', publishReason: 'permission', discardReason: null,
    }])
  })

  it('reads the stored schema state, null before the first sync', async () => {
    response = { data: { hash: 'h', build_id: 'b', built_at: '2026-12-01T10:00:00+00:00' }, error: null }
    await expect(createTextsDocumentsRepository().schemaState()).resolves.toEqual({ hash: 'h', buildId: 'b', builtAt: '2026-12-01T10:00:00+00:00' })

    response = { data: null, error: null }
    await expect(createTextsDocumentsRepository().schemaState()).resolves.toBeNull()
  })

  it('syncs the schema through the server route; 503 means no secret key', async () => {
    fetchMock.mockResolvedValueOnce({ status: 'updated', hash: 'h', buildId: 'b' })
    await expect(createTextsDocumentsRepository().syncSchema()).resolves.toEqual({ status: 'updated' })
    expect(fetchMock).toHaveBeenCalledWith('/api/cms/schema/sync', { method: 'POST' })

    fetchMock.mockRejectedValueOnce(Object.assign(new Error('unavailable'), { statusCode: 503 }))
    await expect(createTextsDocumentsRepository().syncSchema()).resolves.toEqual({ status: 'unavailable' })

    fetchMock.mockRejectedValueOnce(Object.assign(new Error('forbidden'), { statusCode: 403 }))
    await expect(createTextsDocumentsRepository().syncSchema()).rejects.toMatchObject({ code: 'permission_denied' })
  })
})
