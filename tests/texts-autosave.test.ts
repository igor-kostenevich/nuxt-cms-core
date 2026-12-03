import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTextsAutosave, type TextWriteResult } from '../app/admin/texts-autosave'
import type { CmsTextValue } from '../app/data/repositories/texts-documents.repository'

// Autosave of the Texts screen (010c-3, F7 / F8).

function server(initial: CmsTextValue) {
  let stored = initial
  const writes: { value: CmsTextValue, expected: CmsTextValue }[] = []
  let gate: Promise<void> | null = null
  let failNext = false

  return {
    writes,
    get stored() {
      return stored
    },
    /** Another editor changes the text. */
    changeElsewhere(value: CmsTextValue) {
      stored = value
    },
    hold() {
      let release!: () => void
      gate = new Promise((resolve) => {
        release = resolve
      })
      return () => release()
    },
    failOnce() {
      failNext = true
    },
    async write(_: unknown, value: CmsTextValue, expected: CmsTextValue): Promise<TextWriteResult> {
      writes.push({ value, expected })

      if (gate) {
        await gate
        gate = null
      }

      if (failNext) {
        failNext = false
        throw new Error('network')
      }

      if (JSON.stringify(stored) !== JSON.stringify(expected)) {
        return { conflict: true }
      }

      stored = value
      return { ok: true }
    },
    read: async () => stored,
  }
}

describe('autosave of texts', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('saves after a pause in typing, once, expecting what the server confirmed', async () => {
    const backend = server('Old')
    const autosave = createTextsAutosave({ write: backend.write, read: backend.read, debounceMs: 800 })

    autosave.change('k', null, 'Old', 'N')
    autosave.change('k', null, 'Old', 'Ne')
    autosave.change('k', null, 'Old', 'New')
    expect(autosave.state('k')?.status).toBe('pending')

    await vi.advanceTimersByTimeAsync(800)

    expect(backend.writes).toEqual([{ value: 'New', expected: 'Old' }])
    expect(autosave.state('k')?.status).toBe('saved')
    expect(autosave.dirty()).toBe(false)
  })

  it('an answer never overwrites what was typed after it; the newer value goes next', async () => {
    const backend = server('A')
    const saved: CmsTextValue[] = []
    const autosave = createTextsAutosave({ write: backend.write, read: backend.read, onSaved: (_, value) => saved.push(value) })

    const release = backend.hold()
    autosave.change('k', null, 'A', 'B')
    const first = autosave.flush('k')
    autosave.change('k', null, 'A', 'BC')
    release()
    await first
    await autosave.flush('k')

    expect(backend.writes).toEqual([{ value: 'B', expected: 'A' }, { value: 'BC', expected: 'B' }])
    expect(autosave.valueOf('k', 'A')).toBe('BC')
    expect(saved).toEqual(['B', 'BC'])
    expect(backend.stored).toBe('BC')
  })

  it('a conflict keeps what was typed and shows the server value; accept takes it', async () => {
    const backend = server('A')
    const autosave = createTextsAutosave({ write: backend.write, read: backend.read })

    backend.changeElsewhere('Theirs')
    autosave.change('k', null, 'A', 'Mine')
    await autosave.flush('k')

    expect(autosave.state('k')).toMatchObject({ status: 'conflict', local: 'Mine', server: 'Theirs' })
    expect(backend.stored).toBe('Theirs')
    expect(await autosave.settle()).toEqual(['k'])

    autosave.accept('k')
    expect(autosave.state('k')).toMatchObject({ status: 'saved', local: 'Theirs', confirmed: 'Theirs' })
  })

  it('overwrite writes over the server value the editor saw: a still newer change is a new conflict, never lost', async () => {
    const backend = server('A')
    const autosave = createTextsAutosave({ write: backend.write, read: backend.read })

    backend.changeElsewhere('Theirs')
    autosave.change('k', null, 'A', 'Mine')
    await autosave.flush('k')
    expect(autosave.state('k')).toMatchObject({ status: 'conflict', server: 'Theirs' })

    // Meanwhile the other editor changes it again, then we overwrite.
    backend.changeElsewhere('Theirs, newer')
    await autosave.overwrite('k')

    expect(backend.writes.at(-1)).toEqual({ value: 'Mine', expected: 'Theirs' })
    expect(backend.stored).toBe('Theirs, newer')
    expect(autosave.state('k')).toMatchObject({ status: 'conflict', local: 'Mine', server: 'Theirs, newer' })

    // The editor saw this one and confirms it.
    await autosave.overwrite('k')
    expect(backend.stored).toBe('Mine')
    expect(autosave.state('k')?.status).toBe('saved')
  })

  it('a conflict whose server read fails is an error, not a conflict with a value the server does not have', async () => {
    const backend = server('A')
    let readFails = true
    const autosave = createTextsAutosave({
      write: backend.write,
      read: async () => {
        if (readFails) {
          throw new Error('network')
        }

        return backend.stored
      },
    })

    backend.changeElsewhere('Theirs')
    autosave.change('k', null, 'A', 'Mine')
    await autosave.flush('k')
    expect(autosave.state('k')?.status).toBe('error')

    readFails = false
    await autosave.flush('k')
    expect(autosave.state('k')).toMatchObject({ status: 'conflict', server: 'Theirs' })
    expect(backend.stored).toBe('Theirs')
  })

  it('a lost answer: Retry recognises the value that landed and writes nothing twice', async () => {
    const backend = server('A')
    const saved: CmsTextValue[] = []
    const autosave = createTextsAutosave({ write: async (...args) => {
      await backend.write(...args)
      throw new Error('answer lost')
    }, read: backend.read, onSaved: (_, value) => saved.push(value) })

    autosave.change('k', null, 'A', 'B')
    await autosave.flush('k')
    expect(autosave.state('k')?.status).toBe('error')
    expect(backend.stored).toBe('B')

    const writesBefore = backend.writes.length
    await autosave.flush('k')
    expect(backend.writes.length).toBe(writesBefore)
    expect(autosave.state('k')).toMatchObject({ status: 'saved', confirmed: 'B', local: 'B' })
    expect(saved).toEqual(['B'])
  })

  it('a lost answer, then another editor changed it: a conflict, their change is not overwritten', async () => {
    const backend = server('A')
    const autosave = createTextsAutosave({ write: async (...args) => {
      await backend.write(...args)
      throw new Error('answer lost')
    }, read: backend.read })

    autosave.change('k', null, 'A', 'B')
    await autosave.flush('k')
    backend.changeElsewhere('Theirs')
    await autosave.flush('k')

    expect(autosave.state('k')).toMatchObject({ status: 'conflict', server: 'Theirs', local: 'B' })
    expect(backend.stored).toBe('Theirs')
  })

  it('a lost answer, then typed back to the old text: the server is synced, not left on the lost value', async () => {
    const backend = server('A')
    let lose = true
    const autosave = createTextsAutosave({ write: async (...args) => {
      const result = await backend.write(...args)

      if (lose) {
        lose = false
        throw new Error('answer lost')
      }

      return result
    }, read: backend.read })

    autosave.change('k', null, 'A', 'B')
    await autosave.flush('k')
    expect(backend.stored).toBe('B')

    // Back to the text the screen last confirmed: it is not "saved" while the server holds B.
    autosave.change('k', null, 'A', 'A')
    expect(autosave.state('k')?.status).toBe('pending')
    await autosave.flush('k')

    expect(backend.stored).toBe('A')
    expect(autosave.state('k')).toMatchObject({ status: 'saved', confirmed: 'A', local: 'A' })
  })

  it('a failed write is an error until Retry; settle reports it and stops Publish', async () => {
    const backend = server('A')
    const autosave = createTextsAutosave({ write: backend.write, read: backend.read })

    backend.failOnce()
    autosave.change('k', null, 'A', 'B')

    expect(await autosave.settle()).toEqual(['k'])
    expect(autosave.state('k')?.status).toBe('error')
    expect(autosave.dirty()).toBe(true)

    await autosave.flush('k')
    expect(autosave.state('k')?.status).toBe('saved')
    expect(await autosave.settle()).toEqual([])
  })

  it('switching away keeps a pending change: it is still saved', async () => {
    const backend = server('A')
    const autosave = createTextsAutosave({ write: backend.write, read: backend.read })

    autosave.change('uk:page:home:hero.title', null, 'A', 'B')
    // The screen shows another document; nothing calls flush for this text.
    await vi.advanceTimersByTimeAsync(1000)

    expect(backend.stored).toBe('B')
  })
})
