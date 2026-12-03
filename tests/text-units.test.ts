import { describe, expect, it } from 'vitest'
import fixture from './fixtures/text-units.json'
import { canSetAt, isObject, type DocumentNode } from '../app/primitives/paths'
import { translationFits } from '../app/primitives/translation'

// The texts of a document (010c-3): the server decides (cms_texts_units) and
// the Texts screen shows its answer. The rule has one TS mirror in use, the
// structural rule of translationFits (Edit Mode reads translations with it):
// it must agree with the server on the same cases (cms_texts_screen.test.sql
// inlines them; the entry cases are checked there only).

/** Leaf of a registry field, by the kinds the server writes (cms_texts_leaf). */
function serverLeaf(kind: string, address: string): string | null {
  switch (kind) {
    case 'text':
    case 'richText':
      return address
    case 'image':
      return `${address}.alt`
    case 'link':
    case 'button':
      return `${address}.label`
    default:
      return null
  }
}

describe('texts of a document: TS mirrors agree with cms_texts_units', () => {
  it('a page: registry leaves the stored values allow, through items that still exist', () => {
    const original = fixture.page.original as DocumentNode
    const units = fixture.page.registry
      .map(field => ({ field, leaf: serverLeaf(field.kind, field.address) }))
      .filter(({ field, leaf }) => leaf !== null
        && translationFits(original, leaf, field.kind === 'richText' ? { type: 'doc' } : '')
        && canSetAt(isObject(original) ? original : {}, leaf))
      .map(({ leaf }) => leaf!)

    expect([...new Set(units)].sort()).toEqual(fixture.page.units)
  })

})
