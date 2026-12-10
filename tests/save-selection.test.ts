import { describe, expect, it } from 'vitest'
import { createSaveSelection } from '../app/admin/save-selection'

// "Save changes to site" (020-9, C-1): what the person chose survives a
// question read again; nothing is chosen for them after the first reading.

const chosen = (selection: ReturnType<typeof createSaveSelection>, ready: string[]) => ready.filter(key => selection.has(key))

describe('the choice of documents in one question', () => {
  it('the first reading chooses every ready document', () => {
    const selection = createSaveSelection()
    selection.start()
    selection.seed(['a', 'b', 'c'])

    expect(chosen(selection, ['a', 'b', 'c'])).toEqual(['a', 'b', 'c'])
  })

  it('a reading again (after `changed` or a failure) keeps a document left out, out', () => {
    const selection = createSaveSelection()
    selection.start()
    selection.seed(['a', 'b', 'c'])
    selection.set(['c'], false)

    // A published, B changed: the question is read again with B and C ready.
    selection.forget(['a'])
    selection.seed(['b', 'c'])

    expect(chosen(selection, ['b', 'c'])).toEqual(['b'])
  })

  it('a document ready only on a later reading (new, or unavailable before) is not chosen for the person', () => {
    const selection = createSaveSelection()
    selection.start()
    selection.seed(['a', 'b'])

    selection.seed(['a', 'b', 'd', 'e'])

    expect(chosen(selection, ['a', 'b', 'd', 'e'])).toEqual(['a', 'b'])
  })

  it('a document that went on the site is not chosen again in this question', () => {
    const selection = createSaveSelection()
    selection.start()
    selection.seed(['a', 'b'])
    selection.forget(['a'])

    // A has a new draft by someone else and is ready again.
    selection.seed(['a', 'b'])

    expect(chosen(selection, ['a', 'b'])).toEqual(['b'])
  })

  it('a chosen document that became unavailable is not offered; it stays chosen if it comes back', () => {
    const selection = createSaveSelection()
    selection.start()
    selection.seed(['a', 'b'])

    selection.seed(['a'])
    expect(chosen(selection, ['a'])).toEqual(['a'])
    expect(chosen(selection, ['a', 'b'])).toEqual(['a', 'b'])
  })

  it('Select all chooses or leaves out the ready ones, keeping the rest of the choice', () => {
    const selection = createSaveSelection()
    selection.start()
    selection.seed(['a', 'b'])
    selection.set(['a', 'b'], false)
    expect(chosen(selection, ['a', 'b'])).toEqual([])

    // A later reading with a new D: Select all takes the ready ones, D included.
    selection.seed(['a', 'b', 'd'])
    selection.set(['a', 'b', 'd'], true)
    expect(chosen(selection, ['a', 'b', 'd'])).toEqual(['a', 'b', 'd'])
  })

  it('a new question starts from every ready document again', () => {
    const selection = createSaveSelection()
    selection.start()
    selection.seed(['a', 'b'])
    selection.set(['b'], false)

    selection.start()
    expect(selection.has('a')).toBe(false)
    selection.seed(['a', 'b'])
    expect(chosen(selection, ['a', 'b'])).toEqual(['a', 'b'])
  })

  it('before its first reading nothing is chosen and nothing is forgotten into a choice', () => {
    const selection = createSaveSelection()
    selection.start()
    selection.forget(['a'])

    expect(selection.has('a')).toBe(false)
    selection.seed(['a'])
    expect(selection.has('a')).toBe(true)
  })
})
