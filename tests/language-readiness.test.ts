import { describe, expect, it } from 'vitest'
import { ReadinessChangedError, scanReadiness, summarizeReadiness } from '../app/admin/language-readiness'
import type { CmsReadinessDocument, CmsReadinessSlice } from '../app/data/repositories/languages.repository'

// Readiness of a hidden language (020-5): on what is published; drafts said apart;
// the slices are one reading of the site, or it is read again.

function doc(id: number, total: number, translated: number, drafted = 0): CmsReadinessDocument {
  return { rank: 2, id: `d${String(id).padStart(4, '0')}`, target: { page: `p${id}` }, kind: 'page', label: `p${id}`, entryType: null, total, translated, drafted }
}

/** A reader over a list, in slices, with a marker that may change at a given call. */
function reader(list: CmsReadinessDocument[], size: number, markers: (call: number) => string = () => 'm') {
  let call = 0
  const calls: Array<string | null> = []
  const read = async (after: { rank: number, id: string } | null): Promise<CmsReadinessSlice> => {
    calls.push(after?.id ?? null)
    const from = after ? list.findIndex(item => item.id === after.id) + 1 : 0
    return { documents: list.slice(from, from + size), marker: markers(call++), totalCount: list.length }
  }
  return { read, calls }
}

describe('summary of the readiness', () => {
  it('ready only when nothing is missing on the site', () => {
    expect(summarizeReadiness([doc(1, 3, 3), doc(2, 0, 0)])).toMatchObject({ ready: true, missing: 0, total: 3, translated: 3, incomplete: [] })
  })

  it('missing on the site, with what the drafts already translate', () => {
    const summary = summarizeReadiness([doc(1, 3, 2, 1), doc(2, 4, 0, 0), doc(3, 2, 2)])
    expect(summary.ready).toBe(false)
    expect(summary.missing).toBe(5)
    expect(summary.drafted).toBe(1)
    expect(summary.incomplete.map(item => item.id)).toEqual(['d0001', 'd0002'])
  })

  it('translated in the admin but not on the site is not ready', () => {
    // Everything translated in the drafts: still not on the site.
    const summary = summarizeReadiness([doc(1, 3, 0, 3)])
    expect(summary.ready).toBe(false)
    expect(summary.drafted).toBe(3)
  })

  it('a site with nothing to translate is ready', () => {
    expect(summarizeReadiness([]).ready).toBe(true)
  })
})

describe('reading the slices', () => {
  it('every slice by its cursor, each document once', async () => {
    const list = Array.from({ length: 7 }, (_item, index) => doc(index + 1, 1, 1))
    const { read, calls } = reader(list, 3)
    const progress: number[] = []

    const summary = await scanReadiness(read, { size: 3, onProgress: done => progress.push(done) })

    expect(summary.documents).toBe(7)
    expect(calls).toEqual([null, 'd0003', 'd0006'])
    expect(progress).toEqual([3, 6, 7])
  })

  it('a full last slice: one more read finds the end', async () => {
    const list = Array.from({ length: 6 }, (_item, index) => doc(index + 1, 1, 1))
    const { read, calls } = reader(list, 3)

    expect((await scanReadiness(read, { size: 3 })).documents).toBe(6)
    expect(calls).toEqual([null, 'd0003', 'd0006'])
  })

  it('the site changed between slices: read again from the start, not a mix of two states', async () => {
    const list = Array.from({ length: 5 }, (_item, index) => doc(index + 1, 1, 1))
    // The second slice of the first reading sees another state.
    const { read, calls } = reader(list, 2, call => (call === 1 ? 'changed' : 'm'))

    const summary = await scanReadiness(read, { size: 2 })

    expect(summary.documents).toBe(5)
    expect(calls).toEqual([null, 'd0002', null, 'd0002', 'd0004'])
  })

  it('a site that keeps changing: no status, an error', async () => {
    const list = Array.from({ length: 4 }, (_item, index) => doc(index + 1, 1, 1))
    const { read } = reader(list, 2, call => `m${call}`)

    await expect(scanReadiness(read, { size: 2, attempts: 2 })).rejects.toBeInstanceOf(ReadinessChangedError)
  })

  it('stopped (the screen was left): no more slices', async () => {
    const controller = new AbortController()
    controller.abort()
    const { read, calls } = reader([doc(1, 1, 1)], 2)

    await expect(scanReadiness(read, { size: 2, signal: controller.signal })).rejects.toThrow('stopped')
    expect(calls).toEqual([])
  })
})
