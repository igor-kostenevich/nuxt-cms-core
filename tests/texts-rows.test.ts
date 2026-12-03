import { describe, expect, it } from 'vitest'
import { buildTextRows, formatCount, hasText, originalOf, plainOf, richFromText, rowSources } from '../app/admin/texts-rows'
import type { CmsTextUnit, CmsTextsDocument } from '../app/data/repositories/texts-screen.repository'

// Rows of the Texts screen (010c-3): metadata names and orders the server's
// texts; it never adds or hides one.

function unit(address: string, extra: Partial<CmsTextUnit> = {}): CmsTextUnit {
  return { address, leaf: 'text', maxLength: 2000, required: false, codeText: null, returnable: false, original: 'x', translation: null, counted: true, translated: false, items: null, ...extra }
}

function doc(kind: CmsTextsDocument['kind'], units: CmsTextUnit[]): CmsTextsDocument {
  return { kind, key: 'k', entryType: null, title: null, archived: null, openInEditor: false, openBy: null, draftUpdatedAt: null, units }
}

const field = (address: string, kind: string, position: number, extra: object = {}) =>
  ({ address, kind, label: null, defaultText: null, section: null, position, tag: null, item: null, ...extra })

describe('rows of a page', () => {
  it('in page order, with labels, kinds, items and a header at each block', () => {
    const rows = buildTextRows(doc('page', [unit('hero.cta.label'), unit('hero.title'), unit('services.items.a.title'), unit('legacy.text')]), {
      registry: [
        field('hero.title', 'text', 0, { tag: 'h1', section: 'Hero' }),
        field('hero.cta', 'button', 1, { label: 'Main button', section: 'Hero' }),
        field('services.items.a.title', 'text', 2, { section: 'Services', item: 1 }),
      ],
    })

    expect(rows.map(row => [row.unit.address, row.meta.label, row.meta.kind, row.meta.item, row.sectionStart])).toEqual([
      ['hero.title', null, 'heading', null, 'Hero'],
      ['hero.cta.label', 'Main button', 'button', null, null],
      ['services.items.a.title', null, 'text', 1, 'Services'],
      // A text the registry does not describe (any more) still shows, last.
      ['legacy.text', null, null, null, null],
    ])
  })
})

describe('rows of site texts and of an entry with fields', () => {
  it('site texts in the order of cms.texts.ts, with their context', () => {
    const rows = buildTextRows(doc('texts', [unit('nav.home'), unit('nav.about')]), { contexts: { 'nav.home': 'Menu item' } })
    expect(rows.map(row => [row.unit.address, row.meta.context])).toEqual([['nav.home', 'Menu item'], ['nav.about', null]])
  })

  it('an entry with fields in the order of its form; a link by its label', () => {
    const rows = buildTextRows(doc('entry', [unit('apply.label'), unit('summary'), unit('title')]), {
      fieldLabels: { title: 'Title', summary: 'Summary', apply: 'Apply link' },
    })
    expect(rows.map(row => [row.unit.address, row.meta.label])).toEqual([['title', 'Title'], ['summary', 'Summary'], ['apply.label', 'Apply link']])
  })
})

describe('values', () => {
  it('the original is the stored text, else the text from code; text is text a reader sees', () => {
    expect(originalOf(unit('a', { original: null, codeText: 'From code' }))).toBe('From code')
    expect(originalOf(unit('a', { original: 'Stored', codeText: 'From code' }))).toBe('Stored')
    expect(hasText('  ')).toBe(false)
    expect(hasText({ type: 'doc', content: [{ type: 'paragraph' }] })).toBe(false)
    expect(plainOf({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Rich' }] }] })).toBe('Rich')
  })

  it('counts with thousands apart, the same in every admin language', () => {
    expect(formatCount(48023)).toBe('48 023')
    expect(formatCount(1234567)).toBe('1 234 567')
    expect(formatCount(615)).toBe('615')
  })
})

describe('the text from code of a rich field (C-3)', () => {
  it('is written as a rich text document, a paragraph per line, never as a string', () => {
    expect(richFromText('First\nSecond')).toEqual({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'First' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Second' }] },
      ],
    })
    // Blank lines are layout; CRLF is a line break; an empty text is an empty document.
    expect(richFromText('a\r\n\r\n  \nb').content).toHaveLength(2)
    expect(richFromText('')).toEqual({ type: 'doc', content: [] })
    // Not markup: what looks like a tag stays text.
    expect(richFromText('<b>x</b>').content[0]).toEqual({ type: 'paragraph', content: [{ type: 'text', text: '<b>x</b>' }] })
  })
})

describe('one builder of metadata for the table and the file (A-4)', () => {
  const env = {
    pages: [{ key: 'home', fields: [{ address: 'hero.title', kind: 'text', label: 'Heading', defaultText: null, section: 'Hero', position: 1, tag: 'h1', item: null }] }],
    patterns: new Map([['post', [{ pattern: 'body', kind: 'richText', label: 'Body', position: 1, tag: null }]]]),
    texts: [{ key: 'nav.home', context: 'Menu: home' }],
    types: [{ key: 'post' }, { key: 'event', fields: { place: { label: 'Place' } } }],
    t: (key: string) => key,
    label: (value: unknown) => String(value ?? ''),
  }

  it('a page: its registry; a group: the contexts of cms.texts.ts; a type with fields: its labels; a route type: its patterns', () => {
    expect(rowSources({ kind: 'page', pageKey: 'home', entryType: null }, env)).toEqual({ registry: env.pages[0]!.fields })
    expect(rowSources({ kind: 'page', pageKey: 'unknown', entryType: null }, env)).toEqual({ registry: [] })
    expect(rowSources({ kind: 'texts', pageKey: null, entryType: null }, env)).toEqual({ contexts: { 'nav.home': 'Menu: home' } })
    expect(rowSources({ kind: 'entry', pageKey: null, entryType: 'event' }, env)).toEqual({ fieldLabels: { title: 'cms.texts.titleField', place: 'Place' } })
    expect(rowSources({ kind: 'entry', pageKey: null, entryType: 'post' }, env)).toEqual({ patterns: env.patterns.get('post') })
    expect(rowSources({ kind: 'entry', pageKey: null, entryType: 'nope' }, env)).toEqual({ patterns: [] })
  })
})
