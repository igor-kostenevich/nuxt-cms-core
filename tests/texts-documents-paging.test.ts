import { describe, expect, it, vi } from 'vitest'
import { createTextsDocumentsRepository, DRAFTS_PAGE, TEXTS_BATCH } from '../app/data/repositories/texts-documents.repository'

vi.mock('#imports', () => ({ useRuntimeConfig: vi.fn() }))

// Sets larger than the API cuts (1000 rows of an answer) or the server takes
// (1000 documents of a call): read and sent in pages, never cut silently.

const calls: { name: string, args: Record<string, unknown> }[] = []
let respond: (name: string, args: Record<string, unknown>) => { data: unknown, error: unknown } = () => ({ data: [], error: null })

vi.mock('../app/data/supabase-auth', () => ({
  getSupabaseAuthClient: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args })
      return respond(name, args)
    },
  }),
}))

const row = (n: number, total: number) => ({
  target: { entry: `e${n}`, type: 'post' }, kind: 'entry', label: `Post ${n}`, entry_type: 'post',
  draft_updated_at: `2026-12-02T10:00:00.${String(n).padStart(6, '0')}+00:00`, publish_reason: null, discard_reason: null, total_count: total,
})

describe('the list of drafts', () => {
  it('reads every page until it has all of them, past the 1000 rows an answer can hold', async () => {
    calls.length = 0
    const all = 2226
    respond = (_, args) => {
      const from = Number(args.page_offset)
      const size = Math.min(Number(args.page_limit), 1000, all - from)
      return { data: Array.from({ length: size }, (_item, index) => row(from + index, all)), error: null }
    }

    const drafts = await createTextsDocumentsRepository().drafts('uk', 'hash')

    expect(drafts).toHaveLength(all)
    expect(new Set(drafts.map(draft => JSON.stringify(draft.target))).size).toBe(all)
    expect(calls.map(call => call.args.page_offset)).toEqual([0, 500, 1000, 1500, 2000])
    expect(calls.every(call => call.args.page_limit === DRAFTS_PAGE)).toBe(true)
  })

  it('is not cut by a server that returns fewer rows than asked: it asks on from what it has', async () => {
    calls.length = 0
    const all = 450
    respond = (_, args) => {
      const from = Number(args.page_offset)
      return { data: Array.from({ length: Math.min(100, all - from) }, (_item, index) => row(from + index, all)), error: null }
    }

    expect(await createTextsDocumentsRepository().drafts('uk', 'hash')).toHaveLength(all)
    expect(calls.map(call => call.args.page_offset)).toEqual([0, 100, 200, 300, 400])
  })

  it('one request for a short list; nothing for none', async () => {
    calls.length = 0
    respond = () => ({ data: [row(1, 1)], error: null })
    expect(await createTextsDocumentsRepository().drafts('uk', 'hash')).toHaveLength(1)
    expect(calls).toHaveLength(1)

    calls.length = 0
    respond = () => ({ data: [], error: null })
    expect(await createTextsDocumentsRepository().drafts('uk', 'hash')).toEqual([])
    expect(calls).toHaveLength(1)
  })
})

describe('Publish and Discard of many documents', () => {
  const items = (count: number) => Array.from({ length: count }, (_item, index) => ({ target: { entry: `e${index}`, type: 'post' }, draftUpdatedAt: `t${index}` }))
  const answer = (args: Record<string, unknown>) => ({
    data: (args.items as { target: unknown }[]).map(item => ({ target: item.target, status: 'published', reason: null })),
    error: null,
  })

  it('go in requests of TEXTS_BATCH documents, in order, each result kept', async () => {
    calls.length = 0
    respond = (_, args) => answer(args)

    const results = await createTextsDocumentsRepository().publish('uk', items(2226), 'hash')

    expect(results).toHaveLength(2226)
    expect(results.map(result => 'entry' in result.target && result.target.entry)).toEqual(items(2226).map(item => item.target.entry))
    expect(calls.map(call => (call.args.items as unknown[]).length)).toEqual([...Array(11).fill(TEXTS_BATCH), 26])
    expect(calls.every(call => call.name === 'cms_texts_publish')).toBe(true)
  })

  it('a request that fails stops the rest and says so; what went before is not undone or hidden', async () => {
    calls.length = 0
    let sent = 0
    respond = (_, args) => (++sent === 3 ? { data: null, error: { code: 'CMSSC', message: 'The schema of the site changed' } } : answer(args))

    await expect(createTextsDocumentsRepository().discard('uk', items(1000), 'hash')).rejects.toMatchObject({ code: 'schema_changed' })
    expect(calls).toHaveLength(3)
    expect(calls.every(call => call.name === 'cms_texts_discard')).toBe(true)
  })

  it('a short list is one request, as before', async () => {
    calls.length = 0
    respond = (_, args) => answer(args)
    await createTextsDocumentsRepository().publish('uk', items(5), 'hash')
    expect(calls).toHaveLength(1)
  })
})
