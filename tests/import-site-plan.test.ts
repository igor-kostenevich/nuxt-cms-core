import { describe, expect, it } from 'vitest'
import { itemPlans, type ReviewRow } from '../app/admin/translation-file/review'
import { itemBlock, itemTargetKey } from '../app/admin/texts-status'
import type { CmsItemLocale, CmsItemPreview } from '../app/data/repositories/items.repository'

// What "Import and save to the site" would do with each item of a file (020-6).

function row(line: number, page: string, address: string, status: ReviewRow['status'] = 'ready'): ReviewRow {
  return { line, id: `page:${page}:${address}`, context: `Page «${page}» · ${address}`, target: { page }, address, leaf: 'text', original: 'x', value: 'y', previous: null, status, reason: null }
}

function language(code: string, extra: Partial<CmsItemLocale> = {}): CmsItemLocale {
  return { locale: code, active: true, isDefault: code === 'en', draftUpdatedAt: null, draftBy: null, draftMine: true, changes: null, publishedAt: null, otherChanges: false, ...extra }
}

function preview(page: string, extra: Partial<CmsItemPreview> = {}): CmsItemPreview {
  return { target: { page }, kind: 'page', marker: `m-${page}`, live: true, archived: false, originalPublished: true, openInEditor: false, openBy: null, locales: [language('en'), language('uk')], gaps: [], missing: [], blocked: null, ...extra }
}

function plan(rows: ReviewRow[], previews: CmsItemPreview[] | null, overwrite = false) {
  const byKey = new Map((previews ?? []).map(item => [itemTargetKey(item.target), item]))
  return itemPlans(rows, overwrite, previews ? target => byKey.get(itemTargetKey(target)) : null, 'uk')
}

describe('plan of the items of a file', () => {
  it('a live item with nothing in the way goes to the site', () => {
    expect(plan([row(2, 'home', 'hero.title')], [preview('home')])[0]).toMatchObject({ status: 'site', reason: null })
  })

  it('an item with nothing to write is unchanged (never published for the file)', () => {
    expect(plan([row(2, 'home', 'hero.title', 'already_applied')], [preview('home')])[0]).toMatchObject({ status: 'unchanged' })
    // A translation that exists is written only with Overwrite.
    expect(plan([row(2, 'home', 'hero.title', 'exists')], [preview('home')])[0]!.status).toBe('unchanged')
    expect(plan([row(2, 'home', 'hero.title', 'exists')], [preview('home')], true)[0]!.status).toBe('site')
  })

  it('without previews (no rights, or they failed) nothing goes to the site', () => {
    expect(plan([row(2, 'home', 'hero.title')], null)[0]).toMatchObject({ status: 'draft', reason: 'no_preview' })
    expect(plan([row(2, 'home', 'hero.title')], [])[0]).toMatchObject({ status: 'draft', reason: 'no_preview' })
  })

  it('each reason to stay in the draft', () => {
    const one = (extra: Partial<CmsItemPreview>) => plan([row(2, 'home', 'hero.title')], [preview('home', extra)])[0]!.reason
    expect(one({ marker: null })).toBe('not_found')
    expect(one({ kind: 'entry', live: false })).toBe('not_live')
    expect(one({ openInEditor: true })).toBe('open_in_editor')
    expect(one({ blocked: 'schema' })).toBe('schema')
    expect(one({ locales: [language('en', { draftUpdatedAt: 't', otherChanges: true }), language('uk')] })).toBe('other_changes')
  })

  it('stays in the draft for the same shared reasons as the Texts screen, in the same order (one rule, A-1)', () => {
    const cases: Array<Partial<CmsItemPreview>> = [
      { marker: null },
      { blocked: 'not_found' },
      { kind: 'entry', live: false },
      { openInEditor: true },
      { blocked: 'schema' },
      { locales: [language('en', { draftUpdatedAt: 't', otherChanges: true }), language('uk')] },
      // Several at once: the first in the shared order wins on both screens.
      { kind: 'entry', live: false, openInEditor: true, blocked: 'schema' },
      { openInEditor: true, blocked: 'schema' },
    ]

    for (const extra of cases) {
      const item = preview('home', extra)
      expect(plan([row(2, 'home', 'hero.title')], [item])[0]!.reason).toBe(itemBlock(item))
    }
  })

  it('an item without a draft yet is not refused by the import (it writes the draft); Texts has nothing to save', () => {
    const item = preview('home', { blocked: 'no_draft' })
    expect(plan([row(2, 'home', 'hero.title')], [item])[0]!.status).toBe('site')
    expect(itemBlock(item)).toBe('no_draft')
  })

  it('new gaps the file fills: to the site; gaps it leaves, or of another language: to the draft', () => {
    const gaps = [{ locale: 'uk', count: 2, addresses: ['hero.title', 'hero.lead'] }]
    expect(plan([row(2, 'home', 'hero.title'), row(3, 'home', 'hero.lead')], [preview('home', { gaps, blocked: 'incomplete' })])[0]!.status).toBe('site')
    expect(plan([row(2, 'home', 'hero.title')], [preview('home', { gaps })])[0]!.reason).toBe('new_gaps')
    expect(plan([row(2, 'home', 'hero.title')], [preview('home', { gaps: [{ locale: 'de', count: 1, addresses: ['hero.title'] }] })])[0]!.reason).toBe('new_gaps')
  })

  it('only rows that will be written fill a gap', () => {
    const gaps = [{ locale: 'uk', count: 1, addresses: ['hero.title'] }]
    // The row for the gap is a problem (not written): the gap stays.
    expect(plan([row(2, 'home', 'hero.title', 'invalid'), row(3, 'home', 'hero.lead')], [preview('home', { gaps })])[0]!.reason).toBe('new_gaps')
  })

  it('a list of gaps cut short is never read as filled', () => {
    const gaps = [{ locale: 'uk', count: 250, addresses: ['hero.title'] }]
    expect(plan([row(2, 'home', 'hero.title')], [preview('home', { gaps })])[0]!.reason).toBe('gaps_unknown')
  })

  it('old gaps of the live site do not block (only new ones are in `gaps`)', () => {
    const old = [{ locale: 'uk', count: 5, addresses: ['a', 'b', 'c', 'd', 'e'] }]
    expect(plan([row(2, 'home', 'hero.title')], [preview('home', { missing: old })])[0]!.status).toBe('site')
  })

  it('says when other languages or other people\'s drafts go with it', () => {
    const shared = plan([row(2, 'home', 'hero.title')], [preview('home', {
      locales: [language('en', { draftUpdatedAt: 't', draftMine: false }), language('uk', { draftUpdatedAt: 't' })],
    })])[0]!
    expect(shared.otherLocales).toEqual(['en'])
    expect(shared.others).toBe(true)
  })
  it('an entry is the same item whatever the order of the keys of its target (the server reorders them)', () => {
    const entry = { ...row(2, 'x', 'title'), target: { entry: 'E1A2', type: 'post' } }
    const answered = preview('x', { target: JSON.parse('{"type": "post", "entry": "e1a2"}'), kind: 'entry' })
    expect(itemTargetKey(entry.target)).toBe(itemTargetKey(answered.target))
    expect(plan([entry], [answered])[0]!.status).toBe('site')
  })
})
