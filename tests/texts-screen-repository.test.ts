import { describe, expect, it, vi } from 'vitest'
import type { CmsDataError } from '../app/data/errors'
import { createTextsScreenRepository } from '../app/data/repositories/texts-screen.repository'

vi.mock('#imports', () => ({ useRuntimeConfig: vi.fn() }))

let response: { data: unknown, error: unknown } = { data: null, error: null }
const rpc = vi.fn(async () => response)

vi.mock('../app/data/supabase-auth', () => ({ getSupabaseAuthClient: () => ({ rpc }) }))

describe('reads of the Texts screen (010c-3)', () => {
  it('maps a page of entries with their counters and the total across pages', async () => {
    response = {
      data: [{ id: 'e1', title: 'Kava', slug: 'kava', status: 'draft', updated_at: 't', archived_at: null, total: 6, translated: 2, total_count: 120 }],
      error: null,
    }

    const page = await createTextsScreenRepository().entries('post', 'uk', 'h', { search: 'ka', offset: 50 })

    expect(page).toEqual({
      entries: [{ id: 'e1', title: 'Kava', slug: 'kava', status: 'draft', updatedAt: 't', archivedAt: null, total: 6, translated: 2 }],
      total: 120,
    })
    expect(rpc).toHaveBeenLastCalledWith('cms_texts_entries', {
      entry_type: 'post', target_locale: 'uk', schema_hash: 'h', search: 'ka', archived: false, sort: 'manual', page_limit: 50, page_offset: 50,
    })
  })

  it('asks every type by default, or only the given ones (lazy counters)', async () => {
    response = { data: [], error: null }
    const repository = createTextsScreenRepository()

    await repository.progress('uk', 'h')
    expect(rpc).toHaveBeenLastCalledWith('cms_texts_progress', { target_locale: 'uk', schema_hash: 'h' })

    await repository.progress('uk', 'h', ['post'])
    expect(rpc).toHaveBeenLastCalledWith('cms_texts_progress', { target_locale: 'uk', schema_hash: 'h', entry_types: ['post'] })
  })

  it('maps search hits and an empty result', async () => {
    response = {
      data: [{ kind: 'entry', target: { entry: 'e1', type: 'post' }, title: 'Kava', address: 'title', leaf: 'text', original_text: 'Kava', translation_text: 'Кава', total_count: 1 }],
      error: null,
    }
    expect(await createTextsScreenRepository().search('uk', 'кав', 'h')).toEqual({
      hits: [{ kind: 'entry', target: { entry: 'e1', type: 'post' }, title: 'Kava', address: 'title', leaf: 'text', originalText: 'Kava', translationText: 'Кава' }],
      total: 1,
    })

    response = { data: [], error: null }
    expect(await createTextsScreenRepository().search('uk', 'zz', 'h')).toEqual({ hits: [], total: 0 })
  })

  it('a changed schema is schema_changed', async () => {
    response = { data: null, error: { code: 'CMSSC', message: 'The schema of the site changed' } }

    await expect(createTextsScreenRepository().document({ entry: 'e1', type: 'post' }, 'uk', 'old'))
      .rejects.toMatchObject({ code: 'schema_changed' } satisfies Partial<CmsDataError>)
  })
})
