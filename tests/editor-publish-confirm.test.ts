import { describe, expect, it, vi } from 'vitest'
import { ref, shallowRef } from 'vue'
import { createEditorSession } from '../app/editor/session'
import { createEditorUi } from '../app/editor/ui'
import type { CmsItemGaps, CmsItemLocale } from '../app/data/repositories/items.repository'
import { itemPreview } from './fixtures/item-publication'

// Publish asks every time (014 UX; 020-1: an item goes on the site in every
// language, other people's drafts included, so there is no «Don't ask
// again»). The question is the session's, so the toolbar and the dialog of
// Content share it. What it says comes from the server's preview of
// the item (020): what stays untranslated, what else goes with it, and
// whether it may go at all.

const gap = (locale: string, count = 1): CmsItemGaps => ({ locale, count, addresses: [] })
const draftIn = (locale: string): CmsItemLocale => ({
  locale, active: true, isDefault: false, draftUpdatedAt: '2026-12-06T10:00:00Z', draftBy: null, publishedAt: null, otherChanges: false,
})

function setup(options: {
  issues?: unknown[]
  readOnly?: boolean
  /** Left untranslated after the publication (old gaps): a hint. */
  missing?: CmsItemGaps[]
  /** Added by the publication: it does not go. */
  gaps?: CmsItemGaps[]
  /** Languages of the item besides the original. */
  locales?: CmsItemLocale[]
  total?: number
  /** The preview cannot be read. */
  previewFails?: boolean
} = {}) {
  const publish = vi.fn(async () => true)
  const save = vi.fn(async () => true)
  const preview = itemPreview({ missing: options.missing ?? [], gaps: options.gaps ?? [], locales: options.locales ?? [] })
  const previewPublish = vi.fn(async () => (options.previewFails ? null : preview))
  const engine = {
    locale: ref('uk'),
    previewPublish,
    publishGaps: shallowRef<CmsItemGaps[]>([]),
    readOnly: ref(options.readOnly ?? false),
    issues: shallowRef(options.issues ?? []),
    endEdit: vi.fn(),
    status: ref('ready'),
    dirty: ref(true),
    save,
    saveStatus: ref('idle'),
    publish,
    publishError: ref(null),
    saveError: ref(null),
    lock: ref('held'),
    fields: new Map(),
    canTakeOff: ref(true),
    takeOff: vi.fn(async () => true),
    takeOffError: ref<unknown>(null),
    removable: ref(true),
    remove: vi.fn(async () => true),
    removeError: ref<unknown>(null),
  }
  const ui = createEditorUi()
  const session = createEditorSession({
    engine: engine as never,
    view: { select: vi.fn() } as never,
    ui,
    t: key => key,
    navigate: vi.fn(),
    describeGaps: gaps => ({ total: options.total ?? 4, items: gaps.map(entry => `${entry.locale} (${entry.count})`) }),
    languageName: code => code.toUpperCase(),
  })

  return { session, ui, publish, engine, save, previewPublish }
}

describe('publish confirmation', () => {
  it('asks every time: no «Don\'t ask again», nothing remembered skips it (020-1)', async () => {
    const { session, ui, publish } = setup()

    for (const round of [1, 2]) {
      const result = session.publish()
      await vi.waitFor(() => expect(ui.state.dialog).not.toBeNull())
      ui.state.dialog!.resolve('confirm')
      await expect(result).resolves.toBe(true)
      expect(publish).toHaveBeenCalledTimes(round)
    }
  })

  it('asks first, and publishes only when confirmed', async () => {
    const { session, ui, publish } = setup()
    const result = session.publish()

    await vi.waitFor(() => expect(ui.state.dialog).not.toBeNull())
    expect(publish).not.toHaveBeenCalled()
    expect(ui.state.dialog).toMatchObject({ title: 'cms.editor.publish.title', focusCancel: true })

    ui.state.dialog!.resolve('confirm')
    await expect(result).resolves.toBe(true)
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('cancelling publishes nothing', async () => {
    const { session, ui, publish } = setup()
    const result = session.publish()

    await vi.waitFor(() => expect(ui.state.dialog).not.toBeNull())
    ui.state.dialog!.resolve('cancel')

    await expect(result).resolves.toBe(false)
    expect(publish).not.toHaveBeenCalled()
  })

  it('goes to the first issue before asking', async () => {
    const { session, ui, publish } = setup({ issues: [{ fieldId: 'f', key: 'title', kind: 'required', label: 'Title' }] })

    await expect(session.publish()).resolves.toBe(false)
    expect(ui.state.dialog).toBeNull()
    expect(publish).not.toHaveBeenCalled()
  })

  it('a page that became read-only while the question was open is not published', async () => {
    const { session, ui, publish, engine } = setup()
    const result = session.publish()

    await vi.waitFor(() => expect(ui.state.dialog).not.toBeNull())
    engine.readOnly.value = true
    ui.state.dialog!.resolve('confirm')

    await expect(result).resolves.toBe(false)
    expect(publish).not.toHaveBeenCalled()
  })
})

describe('publish confirmation: translations', () => {
  it('names the languages that lack translated texts', async () => {
    const { session, ui } = setup({ missing: [gap('uk', 3), gap('de')] })
    const result = session.publish()

    await vi.waitFor(() => expect(ui.state.dialog).not.toBeNull())
    expect(ui.state.dialog!.notice).toBe('cms.editor.publish.untranslated')
    ui.state.dialog!.resolve('confirm')
    await result
  })

  it('no notice when nothing is missing', async () => {
    const { session, ui } = setup()
    const result = session.publish()

    await vi.waitFor(() => expect(ui.state.dialog).not.toBeNull())
    expect(ui.state.dialog!.notice).toBeUndefined()
    ui.state.dialog!.resolve('confirm')
    await result
  })

  it('more than three languages are counted, not listed in the line, and listed on request', async () => {
    const items = ['a (1)', 'b (1)', 'c (1)', 'd (2)', 'e (1)']
    const { session, ui } = setup({ total: 10, missing: [gap('a'), gap('b'), gap('c'), gap('d', 2), gap('e')] })
    const result = session.publish()

    await vi.waitFor(() => expect(ui.state.dialog).not.toBeNull())
    expect(ui.state.dialog!.notice).toBe('cms.editor.publish.untranslatedMany')
    expect(ui.state.dialog!.noticeItems).toEqual(items)
    ui.state.dialog!.resolve('confirm')
    await result
  })

  it('up to three languages are named in the line itself, with no folded list', async () => {
    const { session, ui } = setup({ total: 10, missing: [gap('a'), gap('b'), gap('c')] })
    const result = session.publish()

    await vi.waitFor(() => expect(ui.state.dialog).not.toBeNull())
    expect(ui.state.dialog!.notice).toBe('cms.editor.publish.untranslated')
    expect(ui.state.dialog!.noticeItems).toBeUndefined()
    ui.state.dialog!.resolve('confirm')
    await result
  })

  it('without the preview nothing is asked or published (it is the confirmation, not a hint)', async () => {
    const { session, ui, publish } = setup({ previewFails: true })

    await expect(session.publish()).resolves.toBe(false)
    expect(ui.state.dialog).toBeNull()
    expect(publish).not.toHaveBeenCalled()
  })

  it('a publication that adds untranslated texts does not go, and says where (020-2)', async () => {
    const { session, ui, publish } = setup({ gaps: [gap('uk', 2)] })

    await expect(session.publish()).resolves.toBe(false)
    expect(ui.state.dialog).toBeNull()
    expect(publish).not.toHaveBeenCalled()
    expect(ui.toasts.some(toast => toast.message === 'cms.editor.publish.newGaps' && toast.tone === 'error')).toBe(true)
  })

  it('the question names the other languages whose drafts go too (020-1)', async () => {
    const { session, ui, publish } = setup({ locales: [draftIn('uk'), draftIn('de')] })
    const result = session.publish()

    await vi.waitFor(() => expect(ui.state.dialog).not.toBeNull())
    expect(ui.state.dialog!.body).toBe('cms.editor.publish.body cms.editor.publish.otherDrafts')
    ui.state.dialog!.resolve('confirm')

    await expect(result).resolves.toBe(true)
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ marker: 'marker-1' }))
  })


  it('a publish that was asked about does not repeat the languages in its toast', async () => {
    const { session, ui } = setup({ missing: [gap('uk', 3)] })
    const result = session.publish()

    await vi.waitFor(() => expect(ui.state.dialog).not.toBeNull())
    ui.state.dialog!.resolve('confirm')
    await result

    expect(session.publishedText.value).toBe('cms.editor.toasts.published')
  })
})

describe('saving a draft', () => {
  const issue = (kind: string) => ({ fieldId: 'f', key: 'author', kind, label: 'Author' })

  it('stores an unfinished draft: an empty required field does not block it', async () => {
    const { session, save } = setup({ issues: [issue('required')] })

    await expect(session.save()).resolves.toBe(true)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('a quiet save says nothing when it succeeds, a normal one does', async () => {
    const quiet = setup({})
    await expect(quiet.session.save({ quiet: true })).resolves.toBe(true)
    expect(quiet.ui.toasts).toHaveLength(0)

    const loud = setup({})
    await expect(loud.session.save()).resolves.toBe(true)
    expect(loud.ui.toasts.some(toast => toast.message === 'cms.editor.toasts.saved')).toBe(true)
  })

  it('does not store a wrong value: over the limit, bad format, out of range, unknown option', async () => {
    for (const kind of ['maxLength', 'format', 'range', 'option']) {
      const { session, save, ui } = setup({ issues: [issue(kind)] })

      await expect(session.save()).resolves.toBe(false)
      expect(save).not.toHaveBeenCalled()
      expect(ui.toasts.some(toast => toast.message === 'cms.editor.status.saveIssues')).toBe(true)
    }
  })
})

describe('deleting for good', () => {
  it('asks first, destructively, and deletes only when confirmed', async () => {
    const { session, ui, engine } = setup({})
    const result = session.remove('Spam')

    await vi.waitFor(() => expect(ui.state.dialog).not.toBeNull())
    expect(ui.state.dialog).toMatchObject({ title: 'cms.editor.remove.title', destructive: true })
    expect(engine.remove).not.toHaveBeenCalled()

    ui.state.dialog!.resolve('confirm')
    await expect(result).resolves.toBe(true)
    expect(engine.remove).toHaveBeenCalledTimes(1)
  })

  it('cancelling deletes nothing', async () => {
    const { session, ui, engine } = setup({})
    const result = session.remove('Spam')

    await vi.waitFor(() => expect(ui.state.dialog).not.toBeNull())
    ui.state.dialog!.resolve('cancel')

    await expect(result).resolves.toBe(false)
    expect(engine.remove).not.toHaveBeenCalled()
  })

  it('does not even ask when the entry cannot be deleted from here', async () => {
    const { session, ui, engine } = setup({})
    engine.removable.value = false

    await expect(session.remove('Spam')).resolves.toBe(false)
    expect(ui.state.dialog).toBeNull()
  })

  it('says so when the server refuses', async () => {
    const { session, ui, engine } = setup({})
    engine.remove.mockResolvedValueOnce(false)
    const result = session.remove('Spam')

    await vi.waitFor(() => expect(ui.state.dialog).not.toBeNull())
    ui.state.dialog!.resolve('confirm')

    await expect(result).resolves.toBe(false)
    expect(ui.toasts.some(toast => toast.tone === 'error' && toast.message.startsWith('cms.editor.remove.failed'))).toBe(true)
  })
})

describe('taking off the site', () => {
  it('takes the entry off and says nothing itself on success (the host does)', async () => {
    const { session, engine } = setup({})

    await expect(session.takeOff()).resolves.toBe(true)
    expect(engine.takeOff).toHaveBeenCalledTimes(1)
  })

  it('does nothing where it is not offered', async () => {
    const { session, engine } = setup({})
    engine.canTakeOff.value = false

    await expect(session.takeOff()).resolves.toBe(false)
    expect(engine.takeOff).not.toHaveBeenCalled()
  })

  it('says so when it fails', async () => {
    const { session, ui, engine } = setup({})
    engine.takeOff.mockResolvedValueOnce(false)

    await expect(session.takeOff()).resolves.toBe(false)
    expect(ui.toasts.some(toast => toast.tone === 'error' && toast.message.startsWith('cms.editor.takeOff.failed'))).toBe(true)
  })
})
