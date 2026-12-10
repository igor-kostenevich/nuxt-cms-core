import { describe, expect, it } from 'vitest'
import {
  COLLAPSED_GROUPS_KEY,
  exceedsLimit,
  duplicateOriginals,
  itemBlock,
  itemStatus,
  navCounter,
  parseCollapsedGroups,
  readCollapsedGroups,
  rowNeedsLabel,
  saveSummary,
  withSectionStarts,
  writeCollapsedGroups,
} from '../app/admin/texts-status'
import type { TextRow } from '../app/admin/texts-rows'
import type { CmsItemLocale, CmsItemPreview } from '../app/data/repositories/items.repository'
import type { CmsTextUnit, CmsTextsDocument } from '../app/data/repositories/texts-screen.repository'

// What the Texts screen says about a document, its counters and its rows (019):
// only from the data it already reads, never a status the data does not support.

function unit(address: string, extra: Partial<CmsTextUnit> = {}): CmsTextUnit {
  return { address, leaf: 'text', maxLength: 2000, required: false, codeText: null, returnable: false, original: 'x', translation: null, counted: true, translated: false, items: null, ...extra }
}

function doc(extra: Partial<CmsTextsDocument> = {}): CmsTextsDocument {
  return { kind: 'page', key: 'home', entryType: null, title: null, archived: null, openInEditor: false, openBy: null, draftUpdatedAt: null, units: [unit('a')], ...extra }
}

function row(address: string, extra: Partial<CmsTextUnit> = {}, meta: Partial<TextRow['meta']> = {}): TextRow {
  return { unit: unit(address, extra), meta: { label: null, kind: 'text', item: null, section: null, context: null, order: [0], ...meta }, sectionStart: null }
}

describe('status of the open item (020-3)', () => {
  const changes = { live: true }

  it('a save that failed, is in conflict or runs comes before the item', () => {
    const withDraft = doc({ draftUpdatedAt: '2026-12-05T10:00:00Z' })
    expect(itemStatus({ save: 'conflict', document: withDraft, item: changes, known: true })).toBe('conflict')
    expect(itemStatus({ save: 'error', document: withDraft, item: changes, known: true })).toBe('error')
    expect(itemStatus({ save: 'saving', document: doc(), item: null, known: true })).toBe('saving')
    // Nothing loaded yet: a running save still shows.
    expect(itemStatus({ save: 'saving', document: null, item: null, known: false })).toBe('saving')
  })

  it('a draft in any language is "Unpublished changes", whatever the language shown', () => {
    // The language on screen has no draft; another one has.
    expect(itemStatus({ save: 'saved', document: doc(), item: changes, known: true })).toBe('changes')
    // The list of changes is not read yet: the draft on screen says it.
    expect(itemStatus({ save: 'saved', document: doc({ draftUpdatedAt: '2026-12-05T10:00:00Z' }), item: null, known: false })).toBe('changes')
  })

  it('"On the site" only when the list of changes is known and the item is not in it', () => {
    expect(itemStatus({ save: 'saved', document: doc(), item: null, known: true })).toBe('live')
    expect(itemStatus({ save: 'saved', document: doc(), item: null, known: false })).toBeNull()
    expect(itemStatus({ save: 'saved', document: null, item: null, known: true })).toBeNull()
  })

  it('an entry not on the site is "Not on the site": taken off, or never published in its original', () => {
    const entry = doc({ kind: 'entry', entryType: 'post', draftUpdatedAt: '2026-12-05T10:00:00Z' })
    expect(itemStatus({ save: 'saved', document: entry, item: { live: false }, known: true })).toBe('offSite')
    expect(itemStatus({ save: 'saved', document: doc({ kind: 'entry', archived: true }), item: null, known: true })).toBe('offSite')
    expect(itemStatus({ save: 'saved', document: entry, item: { live: true }, known: true })).toBe('changes')
    // A page is always on the site.
    expect(itemStatus({ save: 'saved', document: doc(), item: { live: false }, known: true })).toBe('changes')
  })

  it('how much is translated is not a status', () => {
    const untranslated = doc({ units: [unit('a', { translation: null, counted: true })] })
    expect(itemStatus({ save: 'saved', document: untranslated, item: null, known: true })).toBe('live')
  })
})

describe('counters of the navigation', () => {
  it('none in the original', () => {
    expect(navCounter(false, { translated: 3, total: 7 })).toEqual({ kind: 'none' })
  })

  it('a check when all is translated, the count otherwise, never a check for 0 of 0', () => {
    expect(navCounter(true, { translated: 46, total: 46 })).toEqual({ kind: 'done', translated: 46, total: 46 })
    expect(navCounter(true, { translated: 3, total: 7 })).toEqual({ kind: 'count', translated: 3, total: 7 })
    expect(navCounter(true, { translated: 0, total: 7 })).toEqual({ kind: 'count', translated: 0, total: 7 })
    expect(navCounter(true, { translated: 0, total: 0 })).toEqual({ kind: 'count', translated: 0, total: 0 })
  })

  it('loading while counted; nothing while unknown (a failed count stays unknown)', () => {
    expect(navCounter(true, { translated: 46, total: 46 }, true)).toEqual({ kind: 'loading' })
    expect(navCounter(true, undefined)).toEqual({ kind: 'none' })
  })
})

describe('collapsed groups', () => {
  it('reads only known groups; anything broken is "all open"', () => {
    expect(parseCollapsedGroups('["pages","types","other"]')).toEqual(['pages', 'types'])
    expect(parseCollapsedGroups('{not json')).toEqual([])
    expect(parseCollapsedGroups('{"pages":true}')).toEqual([])
    expect(parseCollapsedGroups(null)).toEqual([])
  })

  it('a storage that throws (disabled, full) is no error', () => {
    const throwing = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('full') } }
    expect(readCollapsedGroups(throwing)).toEqual([])
    expect(() => writeCollapsedGroups(throwing, ['pages'])).not.toThrow()
    expect(readCollapsedGroups(null)).toEqual([])
  })

  it('writes and reads back', () => {
    const store = new Map<string, string>()
    const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) }
    writeCollapsedGroups(storage, ['types', 'pages'])
    expect(store.get(COLLAPSED_GROUPS_KEY)).toBe('["pages","types"]')
    expect(readCollapsedGroups(storage)).toEqual(['pages', 'types'])
  })
})

describe('the name of a row without the Field column', () => {
  it('a page text named only by its kind shows no label', () => {
    expect(rowNeedsLabel('page', row('hero.title', { original: 'Welcome' }), new Set())).toBe(false)
  })

  it('a label from code, an item, an empty or a repeated original show it', () => {
    expect(rowNeedsLabel('page', row('hero.cta.label', {}, { label: 'Main button' }), new Set())).toBe(true)
    expect(rowNeedsLabel('page', row('items.0.title', {}, { item: 2 }), new Set())).toBe(true)
    expect(rowNeedsLabel('page', row('hero.note', { original: null, codeText: null, counted: false }), new Set())).toBe(true)

    const rows = [row('a', { original: 'Learn more' }), row('b', { original: ' learn  MORE ' }), row('c', { original: 'Contact' })]
    const duplicates = duplicateOriginals(rows)
    expect(rows.map(item => rowNeedsLabel('page', item, duplicates))).toEqual([true, true, false])
  })

  it('site texts and entries always show it (their keys and fields say what a text is)', () => {
    expect(rowNeedsLabel('texts', row('nav.home'), new Set())).toBe(true)
    expect(rowNeedsLabel('entry', row('client'), new Set())).toBe(true)
  })
})

describe('fixes after the review of 019', () => {
  it('a text over its limit, counted as the database counts it', () => {
    expect(exceedsLimit({ maxLength: 5 }, 'abcdef')).toBe(true)
    expect(exceedsLimit({ maxLength: 5 }, 'abcde')).toBe(false)
    // An emoji is one character.
    expect(exceedsLimit({ maxLength: 2 }, '😀😀')).toBe(false)
    expect(exceedsLimit({ maxLength: null }, 'x'.repeat(5000))).toBe(false)
    const rich = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'abc' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'de' }] }] }
    expect(exceedsLimit({ maxLength: 5 }, rich as never)).toBe(false)
    expect(exceedsLimit({ maxLength: 4 }, rich as never)).toBe(true)
  })

  it('a section keeps its header over the rows a filter leaves; a section with none left has none', () => {
    const rows = [
      row('a', {}, { section: 'Hero' }),
      row('b', {}, { section: 'Hero' }),
      row('c', {}, { section: 'Services' }),
    ].map((item, index, all) => ({ ...item, sectionStart: item.meta.section !== all[index - 1]?.meta.section ? item.meta.section : null }))

    expect(withSectionStarts(rows.slice(1)).map(item => item.sectionStart)).toEqual(['Hero', 'Services'])
    expect(withSectionStarts([rows[0]!, rows[2]!]).map(item => item.sectionStart)).toEqual(['Hero', 'Services'])
    expect(withSectionStarts([rows[2]!]).map(item => item.sectionStart)).toEqual(['Services'])
  })
})

function language(code: string, extra: Partial<CmsItemLocale> = {}): CmsItemLocale {
  return { locale: code, active: true, isDefault: code === 'en', draftUpdatedAt: '2026-12-07T10:00:00Z', draftBy: 'me@example.test', draftMine: true, changes: 1, publishedAt: null, otherChanges: false, ...extra }
}

function preview(extra: Partial<CmsItemPreview> = {}): CmsItemPreview {
  return {
    target: { page: 'home' },
    kind: 'page',
    marker: 'm1',
    live: true,
    archived: false,
    originalPublished: true,
    openInEditor: false,
    openBy: null,
    locales: [language('en')],
    gaps: [],
    missing: [],
    blocked: null,
    ...extra,
  }
}

describe('why an item cannot be saved to the site (020-3)', () => {
  it('can go: null', () => {
    expect(itemBlock(preview())).toBeNull()
    // Old gaps that the changes do not add do not block (020-2).
    expect(itemBlock(preview({ missing: [{ locale: 'uk', count: 3, addresses: ['a'] }] }))).toBeNull()
  })

  it('each refusal, by the preview', () => {
    expect(itemBlock(preview({ marker: null }))).toBe('not_found')
    expect(itemBlock(preview({ blocked: 'not_found' }))).toBe('not_found')
    expect(itemBlock(preview({ blocked: 'no_draft' }))).toBe('no_draft')
    expect(itemBlock(preview({ kind: 'entry', target: { entry: 'e1', type: 'post' }, live: false }))).toBe('not_live')
    expect(itemBlock(preview({ openInEditor: true, openBy: 'Ann' }))).toBe('open_in_editor')
    expect(itemBlock(preview({ blocked: 'schema' }))).toBe('schema')
    expect(itemBlock(preview({ locales: [language('en'), language('uk', { otherChanges: true })] }))).toBe('other_changes')
    expect(itemBlock(preview({ gaps: [{ locale: 'uk', count: 2, addresses: ['hero.title'] }] }))).toBe('incomplete')
    expect(itemBlock(preview({ blocked: 'incomplete' }))).toBe('incomplete')
  })

  it('an entry not on the site is said first: its changes stay in the draft, whatever else holds', () => {
    expect(itemBlock(preview({ kind: 'entry', live: false, archived: true, openInEditor: true, blocked: 'incomplete' }))).toBe('not_live')
  })

  it('an item open in the editor is said before what is in its drafts', () => {
    expect(itemBlock(preview({ openInEditor: true, locales: [language('en', { otherChanges: true })] }))).toBe('open_in_editor')
  })
})

describe('the confirmation of "Save changes to site" (020-3)', () => {
  it('counts what goes; what stays in drafts is listed with why', () => {
    const list = [
      preview({ target: { page: 'home' }, locales: [language('en', { changes: 2 }), language('uk', { changes: 3 })] }),
      preview({ target: { texts: 'nav' }, kind: 'texts', locales: [language('de', { changes: 1, active: false })] }),
      preview({ target: { page: 'about' }, gaps: [{ locale: 'uk', count: 1, addresses: ['a'] }] }),
      preview({ target: { entry: 'e1', type: 'post' }, kind: 'entry', live: false }),
    ]
    const summary = saveSummary(list, ['en', 'uk', 'de'])

    expect(summary.ready.map(item => item.target)).toEqual([{ page: 'home' }, { texts: 'nav' }])
    expect(summary.blocked.map(item => item.block)).toEqual(['incomplete', 'not_live'])
    expect(summary.changes).toBe(6)
    // In the order of the site; a hidden language goes too.
    expect(summary.locales).toEqual(['en', 'uk', 'de'])
    expect(summary.others).toBe(false)
  })

  it('languages without a draft are not counted; other people\'s work is said', () => {
    const summary = saveSummary([
      preview({ locales: [language('en', { draftUpdatedAt: null, changes: null }), language('uk', { draftMine: false, draftBy: 'ann@example.test' })] }),
    ])

    expect(summary.locales).toEqual(['uk'])
    expect(summary.changes).toBe(1)
    expect(summary.others).toBe(true)
  })

  it('other people\'s work in an item that stays in drafts is not said', () => {
    const summary = saveSummary([
      preview(),
      preview({ target: { page: 'about' }, locales: [language('en', { draftMine: false, otherChanges: true })] }),
    ])

    expect(summary.others).toBe(false)
  })
})
