import { describe, expect, it, vi } from 'vitest'
import { CmsDataError } from '../app/data/errors'
import {
  createItemsRepository,
  DRAFTS_PAGE,
  ITEMS_BATCH,
  itemRefusalError,
  itemRefusalOf,
  PREVIEW_BATCH,
  type CmsItemPublication,
} from '../app/data/repositories/items.repository'
import { toCmsDataError } from '../app/data/supabase'

vi.mock('#imports', () => ({ useRuntimeConfig: vi.fn() }))

// Publication of an item (020-1): one client path to cms_item_*. Sets larger
// than the server takes (20 items of a publication, 200 of a preview) go in
// several requests, each its own transaction; nothing is cut silently.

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

const items = (count: number): CmsItemPublication[] => Array.from({ length: count }, (_item, index) => ({
  target: { entry: `e${index}`, type: 'post' },
  marker: `m${index}`,
  versionId: `v${index}`,
}))

const published = (args: Record<string, unknown>) => ({
  data: (args.items as { target: unknown }[]).map(item => ({
    target: item.target,
    status: 'published',
    reason: null,
    details: { status: 'published', publishedAt: '2026-12-06T10:00:00Z', locales: ['en', 'uk'] },
  })),
  error: null,
})

describe('publication of items', () => {
  it('goes in requests of ITEMS_BATCH items, in order, with the source, each result kept', async () => {
    calls.length = 0
    respond = (_, args) => published(args)

    const { results, interrupted } = await createItemsRepository().publish(items(45), 'hash', 'texts')

    expect(interrupted).toBeNull()
    expect(ITEMS_BATCH).toBe(20)
    expect(results).toHaveLength(45)
    expect(results.map(result => 'entry' in result.target && result.target.entry)).toEqual(items(45).map(item => 'entry' in item.target && item.target.entry))
    expect(calls.map(call => (call.args.items as unknown[]).length)).toEqual([20, 20, 5])
    expect(calls.every(call => call.name === 'cms_item_publish' && call.args.source === 'texts' && call.args.schema_hash === 'hash')).toBe(true)
    expect(results[0]).toMatchObject({ status: 'published', publishedAt: '2026-12-06T10:00:00Z', locales: ['en', 'uk'], gaps: [] })
  })

  it('sends the marker and version id as confirmed, and a lock token when Edit Mode has one', async () => {
    calls.length = 0
    respond = (_, args) => published(args)

    await createItemsRepository().publish([{ target: { page: 'home' }, marker: 'm', versionId: 'v', lockToken: 't' }], null, 'editor')
    expect(calls[0]!.args.items).toEqual([{ target: { page: 'home' }, marker: 'm', versionId: 'v', lockToken: 't' }])
  })

  it('reads a refusal with the gaps it names', async () => {
    calls.length = 0
    respond = () => ({
      data: [{
        target: { page: 'home' },
        status: 'skipped',
        reason: 'incomplete',
        details: { gaps: [{ locale: 'uk', count: 2, addresses: ['hero.title', 'hero.lead'] }] },
      }],
      error: null,
    })

    const { results: [result] } = await createItemsRepository().publish(items(1), 'hash', 'editor')
    expect(result).toMatchObject({ status: 'skipped', reason: 'incomplete', gaps: [{ locale: 'uk', count: 2, addresses: ['hero.title', 'hero.lead'] }] })
  })

  it('a request the server refuses stops the rest: what went is answered for, the rest is known not to have gone (C-4)', async () => {
    calls.length = 0
    let sent = 0
    respond = (_, args) => (++sent === 2 ? { data: null, error: { code: '42501', message: 'denied' } } : published(args))

    const { results, interrupted } = await createItemsRepository().publish(items(60), 'hash', 'editor')

    expect(calls).toHaveLength(2)
    expect(results).toHaveLength(20)
    expect(results.every(result => result.status === 'published')).toBe(true)
    expect(interrupted).toMatchObject({ error: { code: 'permission_denied' }, unknown: false })
    expect(interrupted!.failed.map(target => 'entry' in target && target.entry)).toEqual(items(40).slice(20).map(item => 'entry' in item.target && item.target.entry))
    expect(interrupted!.unsent).toHaveLength(20)
  })

  it('a lost answer (no database code, or the request threw) leaves its items unknown, never failed (C-4)', async () => {
    for (const lost of [
      () => ({ data: null, error: { code: '', message: 'TypeError: Failed to fetch' } }),
      () => {
        throw new TypeError('Failed to fetch')
      },
    ]) {
      calls.length = 0
      let sent = 0
      respond = (_, args) => (++sent === 3 ? lost() : published(args))

      const { results, interrupted } = await createItemsRepository().publish(items(45), 'hash', 'texts')

      expect(results).toHaveLength(40)
      expect(interrupted).toMatchObject({ unknown: true, unsent: [] })
      expect(interrupted!.failed).toHaveLength(5)
      expect(interrupted!.error).toBeInstanceOf(CmsDataError)
    }
  })
})

describe('preview of items', () => {
  it('reads what a confirmation shows, in requests of PREVIEW_BATCH, in the order asked', async () => {
    calls.length = 0
    respond = (_, args) => ({
      data: (args.targets as unknown[]).map(target => ({
        target,
        preview: {
          kind: 'entry',
          marker: 'mk',
          live: true,
          archived: false,
          openInEditor: false,
          openBy: null,
          locales: [{ locale: 'uk', active: true, isDefault: false, draftUpdatedAt: 't', draftBy: 'a@b.c', publishedAt: null, otherChanges: false }],
          gaps: [],
          missing: [{ locale: 'uk', count: 1, addresses: ['title'] }],
          blocked: null,
        },
      })),
      error: null,
    })

    const targets = Array.from({ length: 250 }, (_item, index) => ({ entry: `e${index}`, type: 'post' }))
    const previews = await createItemsRepository().preview(targets, 'hash')

    expect(PREVIEW_BATCH).toBe(200)
    expect(calls.map(call => (call.args.targets as unknown[]).length)).toEqual([200, 50])
    expect(previews).toHaveLength(250)
    expect(previews[0]).toMatchObject({
      target: { entry: 'e0', type: 'post' },
      kind: 'entry',
      marker: 'mk',
      locales: [{ locale: 'uk', draftBy: 'a@b.c' }],
      missing: [{ locale: 'uk', count: 1, addresses: ['title'] }],
      blocked: null,
    })
  })

  it('an item that does not exist has no marker', async () => {
    calls.length = 0
    respond = () => ({ data: [{ target: { page: 'gone' }, preview: { blocked: 'not_found' } }], error: null })

    const [preview] = await createItemsRepository().preview([{ page: 'gone' }], null)
    expect(preview).toMatchObject({ marker: null, kind: null, blocked: 'not_found', locales: [], gaps: [] })
  })
})

describe('items with changes (020-3)', () => {
  const row = (index: number, total: number) => ({
    target: { entry: `e${index}`, type: 'post' },
    kind: 'entry',
    label: `Entry ${index}`,
    entry_type: 'post',
    locales: ['en', 'uk'],
    draft_updated_at: '2026-12-07T10:00:00.123456+00:00',
    live: index % 2 === 0,
    total_count: total,
  })

  it('reads every page to the end: "Save changes to site" never stops at the first one', async () => {
    calls.length = 0
    const total = DRAFTS_PAGE * 2 + 7
    respond = (_, args) => {
      const from = args.page_offset as number
      const size = Math.min(args.page_limit as number, total - from)
      return { data: Array.from({ length: Math.max(size, 0) }, (_item, index) => row(from + index, total)), error: null }
    }

    const list = await createItemsRepository().drafts()

    expect(list).toHaveLength(total)
    expect(calls.map(call => call.args.page_offset)).toEqual([0, DRAFTS_PAGE, DRAFTS_PAGE * 2])
    expect(calls.every(call => call.name === 'cms_item_drafts')).toBe(true)
    expect(list[1]).toEqual({
      target: { entry: 'e1', type: 'post' },
      kind: 'entry',
      label: 'Entry 1',
      entryType: 'post',
      locales: ['en', 'uk'],
      draftUpdatedAt: '2026-12-07T10:00:00.123456+00:00',
      live: false,
    })
  })

  it('follows the count of the server, whatever it cuts from a page', async () => {
    calls.length = 0
    // The API cuts every answer at 3 rows; the server says there are 7.
    respond = (_, args) => {
      const from = args.page_offset as number
      return { data: Array.from({ length: Math.max(Math.min(3, 7 - from), 0) }, (_item, index) => row(from + index, 7)), error: null }
    }

    expect(await createItemsRepository().drafts()).toHaveLength(7)
    expect(calls.map(call => call.args.page_offset)).toEqual([0, 3, 6])
  })

  it('a failure is an error, not a shorter list', async () => {
    respond = () => ({ data: null, error: { code: '42501', message: 'denied' } })
    await expect(createItemsRepository().drafts()).rejects.toBeInstanceOf(CmsDataError)
  })
})

describe('refusals of one item', () => {
  it('reads the reason behind an error of a single-item call', () => {
    const error = toCmsDataError({ code: 'CMSOC', message: 'other', details: '', hint: '', name: 'PostgrestError' } as never, 'x')
    expect(itemRefusalOf(error)).toBe('other_changes')
    expect(itemRefusalOf(toCmsDataError({ code: 'CMSCH', message: '', details: '', hint: '', name: 'PostgrestError' } as never, 'x'))).toBe('changed')
    expect(itemRefusalOf(toCmsDataError({ code: '42501', message: '', details: '', hint: '', name: 'PostgrestError' } as never, 'x'))).toBeNull()
    expect(itemRefusalOf(new Error('boom'))).toBeNull()
  })

  it('maps the server codes to errors the admin says', () => {
    const codes = (['changed', 'incomplete', 'open_in_editor', 'lock_lost', 'slug_conflict', 'schema', 'version_conflict', 'no_draft'] as const)
      .map(reason => itemRefusalError(reason, 'x'))

    expect(codes.every(error => error instanceof CmsDataError)).toBe(true)
    expect(codes.map(error => error.code)).toEqual(['changed', 'incomplete', 'locked', 'lock_lost', 'slug_taken', 'schema_changed', 'conflict', 'not_found'])
  })

  it('a refusal of one item and the same code from any call read as one error (one mapping, A-4)', () => {
    const reasons = ['changed', 'incomplete', 'other_changes', 'open_in_editor', 'lock_lost', 'slug_conflict', 'slug_required', 'schema',
      'version_conflict', 'invalid_version', 'no_draft', 'entry_off_site', 'entry_initial_draft', 'no_original', 'not_found'] as const

    for (const reason of reasons) {
      const error = itemRefusalError(reason, 'x')
      // Known to the shared mapping, and read back as the same reason.
      expect(error.code, reason).not.toBe('unknown')
      expect(itemRefusalOf(error), reason).toBe(reason)
    }
  })

  it('discards, restores and puts back with the marker, and says a refusal as its error', async () => {
    calls.length = 0
    respond = name => (name === 'cms_item_discard'
      ? { data: { status: 'discarded', locales: ['en', 'uk'] }, error: null }
      : name === 'cms_item_restore'
        ? { data: { status: 'restored', restoredAt: 't', locales: ['uk'], legacy: true }, error: null }
        : { data: null, error: { code: 'CMSIG', message: 'incomplete', details: '{}', hint: '' } })
    const repository = createItemsRepository()

    await expect(repository.discard({ page: 'home' }, 'm', { schemaHash: 'h', source: 'texts' })).resolves.toEqual(['en', 'uk'])
    await expect(repository.restore({ texts: 'nav' }, 'r', 'm', { schemaHash: 'h', replaceDrafts: true })).resolves.toEqual({ restoredAt: 't', locales: ['uk'], legacy: true })
    await expect(repository.unarchive({ entry: 'e', type: 'post' }, 'h', 'm')).rejects.toMatchObject({ code: 'incomplete' })

    expect(calls.map(call => call.name)).toEqual(['cms_item_discard', 'cms_item_restore', 'cms_item_unarchive'])
    expect(calls[0]!.args).toEqual({ target: { page: 'home' }, marker: 'm', schema_hash: 'h', lock_token: null, source: 'texts' })
    expect(calls[1]!.args).toMatchObject({ revision: 'r', marker: 'm', replace_drafts: true })
  })
})
