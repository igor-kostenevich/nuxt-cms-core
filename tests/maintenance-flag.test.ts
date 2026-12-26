import { describe, expect, it, vi } from 'vitest'
import { createMaintenanceFlag } from '../server/cms/maintenance/flag'

// The flag of a server process (025): fresh for 10 s, then read again with
// waiting; on failure the last value for up to 60 s, else open (fail-open).

function setup(read: (signal: AbortSignal) => Promise<boolean>) {
  let time = 0
  const warn = vi.fn()
  const flag = createMaintenanceFlag({ read, now: () => time, warn, timeoutMs: 50 })
  return { flag, warn, advance: (ms: number) => { time += ms } }
}

describe('createMaintenanceFlag', () => {
  it('uses a value younger than 10 s without reading', async () => {
    const read = vi.fn(async () => true)
    const { flag, advance } = setup(read)

    expect(await flag.get()).toBe(true)
    advance(9_999)
    expect(await flag.get()).toBe(true)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('MNT-TTL-01: reads again after 40 s idle', async () => {
    const values = [true, false]
    const read = vi.fn(async () => values.shift()!)
    const { flag, advance } = setup(read)

    expect(await flag.get()).toBe(true)
    advance(40_000)
    expect(await flag.get()).toBe(false)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('MNT-TTL-03: parallel requests share one read', async () => {
    let resolve!: (value: boolean) => void
    const read = vi.fn(() => new Promise<boolean>((done) => { resolve = done }))
    const { flag } = setup(read)

    const all = Promise.all([flag.get(), flag.get(), flag.get()])
    resolve(true)
    expect(await all).toEqual([true, true, true])
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('keeps the last value for up to 60 s when a read fails', async () => {
    const read = vi.fn<(signal: AbortSignal) => Promise<boolean>>().mockResolvedValueOnce(true).mockRejectedValue(new Error('down'))
    const { flag, advance, warn } = setup(read)

    expect(await flag.get()).toBe(true)
    advance(59_000)
    expect(await flag.get()).toBe(true)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('MNT-TTL-02: opens the site when the last value is older than 60 s and the read fails', async () => {
    const read = vi.fn<(signal: AbortSignal) => Promise<boolean>>().mockResolvedValueOnce(true).mockRejectedValue(new Error('down'))
    const { flag, advance } = setup(read)

    expect(await flag.get()).toBe(true)
    advance(61_000)
    expect(await flag.get()).toBe(false)
  })

  it('opens the site on a failed cold start', async () => {
    const { flag } = setup(async () => {
      throw new Error('no backend')
    })

    expect(await flag.get()).toBe(false)
  })

  it('MNT-TTL-04: a timeout aborts the read, clears the flight, and the next read succeeds', async () => {
    let signal: AbortSignal | undefined
    const read = vi.fn<(s: AbortSignal) => Promise<boolean>>()
      .mockImplementationOnce((s) => {
        signal = s
        return new Promise(() => undefined)
      })
      .mockResolvedValue(true)
    const { flag, advance } = setup(read)

    expect(await flag.get()).toBe(false)
    expect(signal?.aborted).toBe(true)
    advance(10_000)
    expect(await flag.get()).toBe(true)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('waits 10 s after a failure before reading again, answering by the same rule', async () => {
    const read = vi.fn<(signal: AbortSignal) => Promise<boolean>>().mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('down')).mockResolvedValue(false)
    const { flag, advance } = setup(read)

    expect(await flag.get()).toBe(true)
    advance(50_000)
    expect(await flag.get()).toBe(true)
    advance(5_000)
    expect(await flag.get()).toBe(true)
    expect(read).toHaveBeenCalledTimes(2)
    advance(6_000)
    expect(await flag.get()).toBe(false)
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('does not stretch the reserve while it waits after a failure', async () => {
    const read = vi.fn<(signal: AbortSignal) => Promise<boolean>>().mockResolvedValueOnce(true).mockRejectedValue(new Error('down'))
    const { flag, advance } = setup(read)

    expect(await flag.get()).toBe(true)
    advance(55_000)
    expect(await flag.get()).toBe(true)
    advance(6_000)
    expect(await flag.get()).toBe(false)
  })

  it('MNT-TTL-05: the pause after a failure never keeps the last value past 60 s from its read', async () => {
    const read = vi.fn<(signal: AbortSignal) => Promise<boolean>>().mockResolvedValueOnce(true).mockRejectedValue(new Error('down'))
    const { flag, advance } = setup(read)

    expect(await flag.get()).toBe(true) // read at 0
    advance(59_000)
    expect(await flag.get()).toBe(true) // fails at 59 s, pause until 69 s
    advance(1_000)
    expect(await flag.get()).toBe(true) // 60 s: still within the reserve
    advance(1)
    expect(await flag.get()).toBe(false) // 60.001 s: open, though the pause is not over
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('MNT-TTL-06: a successful read after the pause brings back the normal cycle', async () => {
    const read = vi.fn<(signal: AbortSignal) => Promise<boolean>>()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
    const { flag, advance } = setup(read)

    expect(await flag.get()).toBe(false) // cold start fails: open
    advance(9_999)
    expect(await flag.get()).toBe(false) // pause: no read
    expect(read).toHaveBeenCalledTimes(1)
    advance(1)
    expect(await flag.get()).toBe(true) // pause over: read succeeds
    advance(9_999)
    expect(await flag.get()).toBe(true) // fresh again: no read
    expect(read).toHaveBeenCalledTimes(2)
    advance(1)
    expect(await flag.get()).toBe(false) // stale: read again, no pause left over
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('MNT-TTL-07: the flight is cleared after a success, a rejection, a synchronous throw and a timeout', async () => {
    let release!: (value: boolean) => void
    let fail!: (cause: Error) => void
    const read = vi.fn<(signal: AbortSignal) => Promise<boolean>>()
      .mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
      .mockImplementationOnce(() => {
        throw new Error('sync')
      })
      .mockImplementationOnce(() => new Promise(() => undefined))
      .mockResolvedValue(true)
    const { flag, advance } = setup(read)

    // Success: three requests share one read; the next stale request reads again.
    const first = Promise.all([flag.get(), flag.get(), flag.get()])
    release(true)
    expect(await first).toEqual([true, true, true])
    expect(read).toHaveBeenCalledTimes(1)

    // Rejection: shared, answered from the reserve, cleared.
    advance(10_000)
    const second = Promise.all([flag.get(), flag.get()])
    fail(new Error('down'))
    expect(await second).toEqual([true, true])
    expect(read).toHaveBeenCalledTimes(2)

    // Synchronous throw inside read: same rule, cleared.
    advance(10_000)
    expect(await flag.get()).toBe(true)
    expect(read).toHaveBeenCalledTimes(3)

    // Timeout: same rule, cleared.
    advance(10_000)
    expect(await flag.get()).toBe(true)
    expect(read).toHaveBeenCalledTimes(4)

    // A read happens again: no flight was left behind.
    advance(10_000)
    expect(await flag.get()).toBe(true)
    expect(read).toHaveBeenCalledTimes(5)
  })

  it('throttles the warning', async () => {
    const { flag, advance, warn } = setup(async () => {
      throw new Error('down')
    })

    await flag.get()
    advance(10_000)
    await flag.get()
    expect(warn).toHaveBeenCalledTimes(1)
    advance(60_000)
    await flag.get()
    expect(warn).toHaveBeenCalledTimes(2)
  })
})
