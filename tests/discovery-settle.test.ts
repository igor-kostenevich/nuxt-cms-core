import { describe, expect, it } from 'vitest'
import { settleDiscovery, type DiscoveryResult, type DiscoveryResultStatus, type SettleDeps } from '../app/admin/discovery'
import type { CmsFieldsTarget } from '../app/data/repositories/field-discovery.repository'

// What Export waits for (010c-4, S-6, the author's decision): busy waits up to the lease and asks
// again; changed / superseded ask again; stale_build is for a reload; never a loop; what is still
// not fresh is returned for an explicit choice.

const page = (key: string): CmsFieldsTarget => ({ page: key })
const result = (target: CmsFieldsTarget, status: DiscoveryResultStatus): DiscoveryResult => ({ target, status })

function harness(options: {
  /** The answers of `ensure`, one list per call. */
  answers: DiscoveryResult[][]
  /** The state of every target, one list per call (the last one repeats). */
  states?: { target: CmsFieldsTarget, status: string }[][]
}) {
  let clock = 0
  const calls = { ensure: [] as CmsFieldsTarget[][], state: 0, sleeps: [] as number[] }
  let cancelled = false
  const deps: SettleDeps = {
    async ensure(targets) {
      calls.ensure.push(targets)
      return options.answers[Math.min(calls.ensure.length - 1, options.answers.length - 1)]!
    },
    async state() {
      const states = options.states ?? [[]]
      return states[Math.min(calls.state++, states.length - 1)]!
    },
    async sleep(ms) {
      calls.sleeps.push(ms)
      clock += ms
    },
    now: () => clock,
    check() {
      if (cancelled) {
        throw new Error('cancelled')
      }
    },
  }

  return { deps, calls, cancel: () => (cancelled = true) }
}

const OPTIONS = { busyWaitMs: 10_000, pollMs: 1000 }

describe('settleDiscovery (Export)', () => {
  it('everything current: nothing to say, one request', async () => {
    const h = harness({ answers: [[result(page('home'), 'fresh'), result(page('about'), 'saved')]] })
    expect(await settleDiscovery([page('home'), page('about')], h.deps, OPTIONS)).toEqual([])
    expect(h.calls.ensure).toHaveLength(1)
  })

  it('busy: waits while another tab scans, then asks again, and is done when it is current', async () => {
    const h = harness({
      answers: [[result(page('home'), 'busy')], [result(page('home'), 'saved')]],
      states: [[{ target: page('home'), status: 'scanning' }], [{ target: page('home'), status: 'scanning' }], [{ target: page('home'), status: 'fresh' }]],
    })
    expect(await settleDiscovery([page('home')], h.deps, OPTIONS)).toEqual([])
    expect(h.calls.ensure).toEqual([[page('home')], [page('home')]])
    expect(h.calls.sleeps).toEqual([1000, 1000])
  })

  it('busy that never ends: waits no longer than the lease, then lists the target (no endless loop)', async () => {
    const h = harness({
      answers: [[result(page('home'), 'busy')]],
      states: [[{ target: page('home'), status: 'scanning' }]],
    })
    const left = await settleDiscovery([page('home')], h.deps, OPTIONS)
    expect(left).toEqual([result(page('home'), 'busy')])
    // Two rounds at most, each waiting up to the lease (10 s here, one poll a second).
    expect(h.calls.sleeps.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(20_000)
    expect(h.calls.ensure).toHaveLength(3)
  })

  it('changed and superseded: asks again; once the state is fresh nothing is left', async () => {
    const h = harness({
      answers: [[result(page('home'), 'changed'), result(page('about'), 'superseded')], [result(page('home'), 'changed'), result(page('about'), 'fresh')]],
      states: [[{ target: page('home'), status: 'fresh' }]],
    })
    // About is current after the second answer; Home answered `changed` twice but its state is fresh.
    expect(await settleDiscovery([page('home'), page('about')], h.deps, OPTIONS)).toEqual([])
    expect(h.calls.ensure[1]).toEqual([page('home'), page('about')])
  })

  it('changed that is still not fresh is listed', async () => {
    const h = harness({
      answers: [[result(page('home'), 'changed')]],
      states: [[{ target: page('home'), status: 'stale' }]],
    })
    expect(await settleDiscovery([page('home')], h.deps, OPTIONS)).toEqual([result(page('home'), 'changed')])
  })

  it('failed and stale_build are returned as they are, never asked again', async () => {
    const answers = [result(page('a'), 'failed'), result(page('b'), 'stale_build'), result(page('c'), 'fresh')]
    const h = harness({ answers: [answers] })
    expect(await settleDiscovery([page('a'), page('b'), page('c')], h.deps, OPTIONS)).toEqual([answers[0], answers[1]])
    expect(h.calls.ensure).toHaveLength(1)
  })

  it('stops at once when cancelled (the dialog closed), also while waiting', async () => {
    const h = harness({
      answers: [[result(page('home'), 'busy')]],
      states: [[{ target: page('home'), status: 'scanning' }]],
    })
    const original = h.deps.sleep
    h.deps.sleep = async (ms) => {
      h.cancel()
      await original(ms)
    }
    await expect(settleDiscovery([page('home')], h.deps, OPTIONS)).rejects.toThrow('cancelled')
  })
})
