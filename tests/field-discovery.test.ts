import { afterEach, describe, expect, it, vi } from 'vitest'
import { DISCOVERY_MESSAGE, discoveryOutcome } from '../app/admin/discovery-protocol'
import { createDiscoveryQueue, discoveryUrl, scanTarget, type DiscoveryDeps, type DiscoveryTask } from '../app/admin/discovery'
import { buildTextRows } from '../app/admin/texts-rows'
import { registryFields, registrySettled } from '../app/editor/discovery'
import type { CmsDiscoveryClaim, CmsTypeFieldPattern } from '../app/data/repositories/field-discovery.repository'
import type { CmsTextUnit, CmsTextsDocument } from '../app/data/repositories/texts-screen.repository'
import type { DiscoveryOutcome } from '../app/admin/discovery-protocol'

// Field discovery (010c-2, MASTER_PLAN C-123): the message of the frame, the
// queue of the admin, and the fields of one entry of a type with a route.

describe('the message of a discovery frame', () => {
  const frame = {}
  const expected = { origin: 'https://site.test', source: frame, scanId: 'scan-1' }
  const message = (data: unknown, origin = 'https://site.test', source: unknown = frame) => ({ origin, source, data }) as MessageEvent

  it('is taken from this origin, this frame and this scan', () => {
    expect(discoveryOutcome(message({ type: DISCOVERY_MESSAGE, scanId: 'scan-1', outcome: { status: 'saved' } }), expected))
      .toEqual({ status: 'saved' })
    expect(discoveryOutcome(message({ type: DISCOVERY_MESSAGE, scanId: 'scan-1', outcome: { status: 'failed', reason: 'unbound' } }), expected))
      .toEqual({ status: 'failed', reason: 'unbound' })
  })

  it('is ignored from another origin, another window or another scan', () => {
    const data = { type: DISCOVERY_MESSAGE, scanId: 'scan-1', outcome: { status: 'saved' } }

    expect(discoveryOutcome(message(data, 'https://evil.test'), expected)).toBeNull()
    expect(discoveryOutcome(message(data, 'https://site.test', {}), expected)).toBeNull()
    expect(discoveryOutcome(message(data, 'https://site.test', null), { ...expected, source: null })).toBeNull()
    expect(discoveryOutcome(message({ ...data, scanId: 'scan-0' }), expected)).toBeNull()
  })

  it('is ignored when it is not a discovery message', () => {
    expect(discoveryOutcome(message('hello'), expected)).toBeNull()
    expect(discoveryOutcome(message({ type: 'other', scanId: 'scan-1', outcome: { status: 'saved' } }), expected)).toBeNull()
    expect(discoveryOutcome(message({ type: DISCOVERY_MESSAGE, scanId: 'scan-1', outcome: { status: 'deleted' } }), expected)).toBeNull()
    expect(discoveryOutcome(message({ type: DISCOVERY_MESSAGE, scanId: 'scan-1', outcome: { status: 'failed', reason: 'x' } }), expected)).toBeNull()
  })
})

describe('the address of a scan', () => {
  it('a page at its path; an entry by id under the route of its type', () => {
    expect(discoveryUrl({ target: { page: 'home' }, path: '/' }, { status: 'claimed', token: 't1' }, 's1'))
      .toBe('/admin/edit/?discover=s1&scan=t1')
    expect(discoveryUrl({ target: { type: 'post' }, path: '/blog/' }, { status: 'claimed', token: 't1', entry: { id: 'e1', slug: 'kava' } }, 's1'))
      .toBe('/admin/edit/blog/kava?entry=e1&discover=s1&scan=t1')
    expect(discoveryUrl({ target: { type: 'post' }, path: '/blog/' }, { status: 'claimed', token: 't1', entry: { id: 'e1' } }, 's1'))
      .toBe('/admin/edit/blog/entry?entry=e1&discover=s1&scan=t1')
  })
})

function deps(claims: CmsDiscoveryClaim[], outcomes: DiscoveryOutcome[]) {
  const runs: string[] = []
  const claim = vi.fn(async () => claims.shift() ?? { status: 'fresh' as const })
  const fail = vi.fn(async () => true)
  let active = 0
  let most = 0
  const value: DiscoveryDeps = {
    claim,
    fail,
    run: vi.fn(async (url: string) => {
      active++
      most = Math.max(most, active)
      runs.push(url)
      await new Promise(resolve => setTimeout(resolve, 1))
      active--
      return outcomes.shift() ?? { status: 'saved' }
    }),
    idle: async () => undefined,
    scanId: () => `s${runs.length + 1}`,
  }
  return { deps: value, claim, fail, runs, most: () => most }
}

const options = { retries: 2, timeoutMs: 20_000 }
const home: DiscoveryTask = { target: { page: 'home' }, path: '/' }

describe('scanning a target', () => {
  it('a current target is not scanned; a busy one is left to the other tab; an empty type is no error', async () => {
    for (const status of ['fresh', 'busy', 'empty'] as const) {
      const { deps: d, runs } = deps([status === 'busy' ? { status, until: 'x' } : { status }], [])
      expect(await scanTarget(home, d, options)).toEqual({ target: home.target, status })
      expect(runs).toEqual([])
    }
  })

  it('retries a timeout with its own lease, then records the failure with the last token', async () => {
    const { deps: d, claim, fail } = deps(
      [{ status: 'claimed', token: 't1' }, { status: 'claimed', token: 't2' }, { status: 'claimed', token: 't3' }],
      [{ status: 'failed', reason: 'timeout' }, { status: 'failed', reason: 'load' }, { status: 'failed', reason: 'timeout' }],
    )

    expect(await scanTarget({ ...home, force: true }, d, options)).toEqual({ target: home.target, status: 'failed', reason: 'timeout' })
    expect(claim.mock.calls.map(call => (call as unknown[])[1])).toEqual([
      { force: true, previousToken: null },
      { force: false, previousToken: 't1' },
      { force: false, previousToken: 't2' },
    ])
    expect(fail).toHaveBeenCalledWith(home.target, 't3', 'timeout')
  })

  it('does not retry what a retry cannot change', async () => {
    const { deps: d, runs, fail } = deps([{ status: 'claimed', token: 't1' }], [{ status: 'failed', reason: 'blocked' }])

    expect(await scanTarget(home, d, options)).toEqual({ target: home.target, status: 'failed', reason: 'blocked' })
    expect(runs).toHaveLength(1)
    expect(fail).toHaveBeenCalledWith(home.target, 't1', 'blocked')
  })

  it('scans again once when the page changed during the scan', async () => {
    const { deps: d, runs } = deps(
      [{ status: 'claimed', token: 't1' }, { status: 'claimed', token: 't2' }],
      [{ status: 'changed' }, { status: 'saved' }],
    )

    expect(await scanTarget(home, d, options)).toEqual({ target: home.target, status: 'saved' })
    expect(runs).toHaveLength(2)
  })

  it('an admin older than the synced deployment scans nothing and records no failure', async () => {
    const before = deps([{ status: 'stale_build' }], [])
    expect(await scanTarget(home, before.deps, options)).toEqual({ target: home.target, status: 'stale_build' })
    expect(before.runs).toEqual([])

    // A deploy synced during the scan: the save wrote nothing.
    const during = deps([{ status: 'claimed', token: 't1' }], [{ status: 'stale_build' }])
    expect(await scanTarget(home, during.deps, options)).toEqual({ target: home.target, status: 'stale_build' })
    expect(during.fail).not.toHaveBeenCalled()

    const queue = createDiscoveryQueue(deps([{ status: 'stale_build' }], []).deps, options)
    await queue.add([home])
    expect(queue.staleBuild()).toBe(true)
    expect(queue.failures()).toEqual([])
  })

  it('a superseded scan is done: Edit Mode wrote a newer registry', async () => {
    const { deps: d, fail } = deps([{ status: 'claimed', token: 't1' }], [{ status: 'superseded' }])

    expect(await scanTarget(home, d, options)).toEqual({ target: home.target, status: 'superseded' })
    expect(fail).not.toHaveBeenCalled()
  })
})

describe('the queue', () => {
  it('runs one frame at a time, and a target once per run', async () => {
    const claims: CmsDiscoveryClaim[] = [
      { status: 'claimed', token: 'a' },
      { status: 'claimed', token: 'b' },
      { status: 'claimed', token: 'c' },
    ]
    const { deps: d, runs, most } = deps(claims, [])
    const queue = createDiscoveryQueue(d, options)

    const first = queue.add([home, { target: { page: 'about' }, path: '/about' }])
    const again = queue.add([home, { target: { page: 'contact' }, path: '/contact' }])
    const results = await Promise.all([first, again])

    expect(runs).toHaveLength(3)
    expect(most()).toBe(1)
    expect(results[1][0]).toBe(results[0][0])
    expect(queue.progress()).toEqual({ running: false, total: 0, done: 0 })
  })

  it('keeps the failures of the tab until a later scan of the target succeeds', async () => {
    const { deps: d } = deps(
      [{ status: 'claimed', token: 'a' }, { status: 'claimed', token: 'b' }],
      [{ status: 'failed', reason: 'unbound' }, { status: 'saved' }],
    )
    const queue = createDiscoveryQueue(d, options)

    await queue.add([home])
    expect(queue.failures()).toEqual([{ target: home.target, status: 'failed', reason: 'unbound' }])

    await queue.add([{ ...home, force: true }])
    expect(queue.failures()).toEqual([])
  })
})

describe('the registry settles', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('when it stays still, not when it has some number of fields', async () => {
    vi.useFakeTimers()
    const revision = { value: 0 }
    const settled = registrySettled({ registryRevision: revision } as never, { quietMs: 1000, maxMs: 6000 })
    let done: boolean | null = null
    void settled.then((value) => {
      done = value
    })

    await vi.advanceTimersByTimeAsync(800)
    revision.value = 3
    await vi.advanceTimersByTimeAsync(800)
    expect(done).toBeNull()

    await vi.advanceTimersByTimeAsync(400)
    expect(done).toBe(true)
  })

  it('gives up after the longest wait', async () => {
    vi.useFakeTimers()
    const revision = { value: 0 }
    const settled = registrySettled({ registryRevision: revision } as never, { quietMs: 1000, maxMs: 2000 })
    const timer = setInterval(() => {
      revision.value++
    }, 200)

    await vi.advanceTimersByTimeAsync(2200)
    clearInterval(timer)
    expect(await settled).toBe(false)
  })
})

describe('discovery of a type, end to end (Engine scopes → patterns → registry → the rows of another entry)', () => {
  const el = {} as HTMLElement
  const text = (key: string, extra: object = {}) => ({ id: key, key, kind: 'text' as const, el, api: undefined, ...extra })
  const item = (key: string) => ({ id: `item:${key}`, key, kind: 'item' as const, el, api: {} as never })

  // The scanned entry: two sections with nested facts; a slot renders its own values.
  const scanned = [
    text('title', { label: 'Title', defaultText: () => 'Kava in Lviv' }),
    item('sections.intro'),
    text('sections.intro.title', { label: 'Section title', defaultText: () => 'Kava story' }),
    item('sections.intro.facts.f1'),
    text('sections.intro.facts.f1.text', { label: 'Fact' }),
    item('sections.intro.facts.f2'),
    text('sections.intro.facts.f2.text', { label: 'Fact' }),
    item('sections.9b1e7c'),
    text('sections.9b1e7c.title', { label: 'Section title' }),
  ]

  /** What the database keeps of the patterns (cms_entry_type_fields): no text of an entry. */
  function stored(fields: ReturnType<typeof registryFields>): CmsTypeFieldPattern[] {
    return (JSON.parse(JSON.stringify(fields)) as { address: string, kind: string, label?: string, position?: number, tag?: string }[])
      .map(field => ({ pattern: field.address, kind: field.kind, label: field.label ?? null, position: field.position ?? null, tag: field.tag ?? null }))
  }

  /** A text of another entry as the server returns it (cms_texts_document). */
  function unit(address: string, items: number[] | null, original: string): CmsTextUnit {
    return { address, leaf: 'text', maxLength: 2000, required: address === 'title', codeText: null, returnable: false, original, translation: null, counted: true, translated: false, items }
  }

  it('names and orders the texts of another entry: other ids, nested lists, a text without metadata', () => {
    const fields = registryFields({ fields: new Map(scanned.map(field => [field.id, field])) } as never, true)

    expect(fields.map(field => field.address)).toEqual(['title', 'sections.*.title', 'sections.*.facts.*.text'])
    // No text of the scanned entry travels with the type.
    expect(fields.every(field => field.defaultText === undefined && field.section === undefined)).toBe(true)

    // Another entry, in the server's order (address order; items as stored).
    const document: CmsTextsDocument = {
      kind: 'entry', key: 'e2', entryType: 'post', title: 'Tea', archived: false, openInEditor: false, openBy: null, draftUpdatedAt: null,
      units: [
        unit('title', null, 'Tea'),
        unit('sections.b2.title', [2], 'Second'),
        unit('sections.a1.facts.z9.text', [1, 1], 'Green'),
        unit('sections.a1.note', [1], 'Only this entry'),
        unit('sections.a1.title', [1], 'Leaves'),
      ],
    }

    expect(buildTextRows(document, { patterns: stored(fields) }).map(row => [row.unit.address, row.meta.label])).toEqual([
      ['title', 'Title'],
      // The first section, its title first, then its facts; then the next section.
      ['sections.a1.title', 'Section title'],
      ['sections.a1.facts.z9.text', 'Fact'],
      ['sections.b2.title', 'Section title'],
      // No metadata (the scanned entry had no note): still a row, after the labelled ones.
      ['sections.a1.note', null],
    ])
    expect(JSON.stringify(buildTextRows(document, { patterns: stored(fields) }))).not.toContain('Kava')
  })
})
