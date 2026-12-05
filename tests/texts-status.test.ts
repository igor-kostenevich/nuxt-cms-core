import { describe, expect, it } from 'vitest'
import {
  COLLAPSED_GROUPS_KEY,
  discardRefused,
  documentStatus,
  exceedsLimit,
  duplicateOriginals,
  initialReviewTab,
  navCounter,
  parseCollapsedGroups,
  readCollapsedGroups,
  rowNeedsLabel,
  withSectionStarts,
  writeCollapsedGroups,
} from '../app/admin/texts-status'
import type { TextRow } from '../app/admin/texts-rows'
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

describe('status of the open document', () => {
  const base = { draft: null, translating: false }

  it('a save that failed, is in conflict or runs comes before the stored state', () => {
    const withDraft = doc({ draftUpdatedAt: '2026-12-05T10:00:00Z' })
    expect(documentStatus({ ...base, save: 'conflict', document: withDraft })).toBe('conflict')
    expect(documentStatus({ ...base, save: 'error', document: withDraft })).toBe('error')
    expect(documentStatus({ ...base, save: 'saving', document: doc() })).toBe('saving')
    // Nothing loaded yet: a running save still shows.
    expect(documentStatus({ ...base, save: 'saving', document: null })).toBe('saving')
  })

  it('a stored draft of the language is "Draft saved"', () => {
    expect(documentStatus({ ...base, save: 'saved', document: doc({ draftUpdatedAt: '2026-12-05T10:00:00Z' }) })).toBe('draft')
  })

  it('"Published" only with stored texts and no draft — never from texts of code or a fallback', () => {
    expect(documentStatus({ ...base, save: 'saved', document: doc() })).toBe('published')
    // Every text from code: nothing in the database says it was published.
    expect(documentStatus({ ...base, save: 'saved', document: doc({ units: [unit('a', { original: null, codeText: 'Hi' })] }) })).toBeNull()
    // A translation with no stored translation: the site shows the original (fallback).
    expect(documentStatus({ save: 'saved', draft: null, translating: true, document: doc() })).toBe('untranslated')
    expect(documentStatus({ save: 'saved', draft: null, translating: true, document: doc({ units: [unit('a', { translation: 'Привіт' })] }) })).toBe('published')
  })

  it('nothing to translate is not "Not translated"', () => {
    const empty = doc({ units: [unit('a', { original: null, counted: false })] })
    expect(documentStatus({ save: 'saved', draft: null, translating: true, document: empty })).toBeNull()
  })

  it('an entry off the site is "Unpublished": archived, or its draft refused as entry_off_site', () => {
    const entry = doc({ kind: 'entry', entryType: 'post', draftUpdatedAt: '2026-12-05T10:00:00Z' })
    expect(documentStatus({ ...base, save: 'saved', document: entry, draft: { publishReason: 'entry_off_site' } })).toBe('unpublished')
    expect(documentStatus({ ...base, save: 'saved', document: doc({ kind: 'entry', archived: true }) })).toBe('unpublished')
    expect(documentStatus({ ...base, save: 'saved', document: entry, draft: { publishReason: 'other_changes' } })).toBe('draft')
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

describe('the first tab of Review changes', () => {
  it('what can be published first, else what needs its editor', () => {
    expect(initialReviewTab(4, 12)).toBe('ready')
    expect(initialReviewTab(4, 0)).toBe('ready')
    expect(initialReviewTab(0, 12)).toBe('blocked')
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

  it('Revert to published is withheld only for refusals that last', () => {
    expect(discardRefused({ discardReason: 'entry_initial_draft' })).toBe(true)
    expect(discardRefused({ discardReason: 'other_changes' })).toBe(true)
    expect(discardRefused({ discardReason: 'schema' })).toBe(true)
    // Passing ones (and no answer) leave it to the server.
    expect(discardRefused({ discardReason: 'changed' })).toBe(false)
    expect(discardRefused({ discardReason: 'open_in_editor' })).toBe(false)
    expect(discardRefused({ discardReason: null })).toBe(false)
    expect(discardRefused(null)).toBe(false)
  })
})
