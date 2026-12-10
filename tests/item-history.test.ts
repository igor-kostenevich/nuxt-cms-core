import { describe, expect, it, vi } from 'vitest'
import { mergeVersions, pinnedVersion, restorePlan } from '../app/admin/history'
import { eventLocale, versionSuffix } from '../app/admin/activity-view'
import { createItemsRepository, type CmsItemLocale, type CmsItemVersion } from '../app/data/repositories/items.repository'
import type { CmsActivityEvent } from '../app/types/activity'

vi.mock('#imports', () => ({ useRuntimeConfig: vi.fn() }))

// History of an item (020-7): versions of every language, what a Restore does,
// "Show more" and a row opened from Activity, the source of a publication.

const calls: Array<{ name: string, args: Record<string, unknown> }> = []

vi.mock('../app/data/supabase-auth', () => ({
  getSupabaseAuthClient: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args })
      return { data: [], error: null }
    },
  }),
}))

function version(revision: string, extra: Partial<CmsItemVersion> = {}): CmsItemVersion {
  return { revision, versionId: `v-${revision}`, createdAt: '2026-12-08T10:00:00Z', locales: ['en', 'uk'], legacy: false, author: null, source: null, current: false, ...extra }
}

function language(code: string, draft = false): CmsItemLocale {
  return { locale: code, active: true, isDefault: code === 'en', draftUpdatedAt: draft ? 't' : null, draftBy: null, draftMine: true, changes: null, publishedAt: null, otherChanges: false }
}

describe('what a Restore of a version does', () => {
  it('restores every language of the version in the CMS, hidden ones too; replaces their drafts; others stay', () => {
    const plan = restorePlan({ locales: ['en', 'uk', 'de'] }, {
      // `de` is hidden: still a language of the CMS (the preview lists every one).
      locales: [{ ...language('en'), draftUpdatedAt: 't' }, language('uk'), { ...language('de'), active: false }, language('pl', true)],
    })

    expect(plan.restored).toEqual(['en', 'uk', 'de'])
    expect(plan.replaced).toEqual(['en'])
    expect(plan.untouched).toEqual(['pl'])
    expect(plan.skipped).toEqual([])
  })

  it('skips languages deleted since the version; nothing left: nothing to restore', () => {
    expect(restorePlan({ locales: ['en', 'fr'] }, { locales: [language('en')] })).toMatchObject({ restored: ['en'], skipped: ['fr'] })
    expect(restorePlan({ locales: ['fr'] }, { locales: [language('en', true)] })).toEqual({ restored: [], replaced: [], untouched: ['en'], skipped: ['fr'] })
  })

  it('a legacy revision restores its one language', () => {
    expect(restorePlan({ locales: ['uk'] }, { locales: [language('en', true), language('uk', true)] }))
      .toEqual({ restored: ['uk'], replaced: ['uk'], untouched: ['en'], skipped: [] })
  })
})

describe('Show more and a row opened from Activity', () => {
  it('a new page is appended without repeating a row', () => {
    expect(mergeVersions([version('a'), version('b')], [version('b'), version('c')]).map(item => item.revision)).toEqual(['a', 'b', 'c'])
  })

  it('the row from Activity shows apart only while the list does not hold it', () => {
    const target = version('z')
    expect(pinnedVersion([version('a')], target)).toBe(target)
    // After "Show more" brought it into the list: once, in the list.
    expect(pinnedVersion([version('a'), version('z')], target)).toBeNull()
    expect(pinnedVersion([version('a')], null)).toBeNull()
  })
})

describe('reading the history', () => {
  it('pages by a cursor of time and revision', async () => {
    calls.length = 0
    await createItemsRepository().versions({ page: 'home' }, { createdAt: '2026-12-08T10:00:00Z', revision: '00000000-0000-4000-8000-000000000001' })
    expect(calls[0]).toEqual({
      name: 'cms_item_versions',
      args: { target: { page: 'home' }, page_limit: 30, before_at: '2026-12-08T10:00:00Z', before_revision: '00000000-0000-4000-8000-000000000001' },
    })
  })

  it('a link that is not a revision id makes no request', async () => {
    calls.length = 0
    await expect(createItemsRepository().versionOf({ page: 'home' }, 'not-an-id')).resolves.toBeNull()
    expect(calls).toEqual([])
  })
})

describe('a publication in Activity', () => {
  const t = (key: string) => key
  const event = (details: Record<string, unknown> | null, action = 'publish') => ({ action, details } as unknown as CmsActivityEvent)

  it('names its languages and where it came from, as its event says', () => {
    expect(versionSuffix(event({ locales: ['en', 'uk'], source: 'csv' }), t)).toBe(' · EN, UK · cms.activity.source.csv')
    expect(versionSuffix(event({ locales: ['en'], source: 'texts' }), t)).toBe(' · EN · cms.activity.source.texts')
  })

  it('Edit Mode, an unknown source or no details: no source', () => {
    expect(versionSuffix(event({ locales: ['en'], source: 'editor' }), t)).toBe(' · EN')
    expect(versionSuffix(event({ locales: ['en'], source: 'something' }), t)).toBe(' · EN')
    expect(versionSuffix(event(null), t)).toBe('')
  })

  it('a restore names its languages, never a source; other actions nothing', () => {
    expect(versionSuffix(event({ locales: ['uk'], source: 'csv' }, 'restore'), t)).toBe(' · UK')
    expect(versionSuffix(event({ locales: ['uk'] }, 'archive'), t)).toBe('')
  })
  it('the language under the title: none for a version (its languages are in the title), the old one before 020', () => {
    expect(eventLocale({ ...event({ locales: ['en', 'uk'] }), locale: 'uk' } as CmsActivityEvent)).toBeNull()
    expect(eventLocale({ ...event(null), locale: 'uk' } as CmsActivityEvent)).toBe('uk')
    expect(eventLocale({ ...event({ locales: [] }), locale: 'en' } as CmsActivityEvent)).toBe('en')
  })
})
