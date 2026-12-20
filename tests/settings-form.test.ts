import { describe, expect, it } from 'vitest'
import {
  addUnconfirmed,
  afterConflict,
  fromEditState,
  fromSnapshot,
  hasUnsavedChanges,
  isDirty,
  toSave,
  toSnapshot,
  UNCONFIRMED_LIMIT,
  type SettingsFormValues,
} from '../app/admin/settings-form'
import type { SiteSettingsEditState } from '../app/types/settings'

const state: SiteSettingsEditState = {
  revision: 3,
  siteName: 'Ranok',
  contactEmail: 'hello@ranok.test',
  contactPhone: null,
  address: 'Main street 1\nKyiv',
  logoMediaId: 'logo-a',
  logo: null,
  socialLinks: [{ network: 'instagram', url: 'https://instagram.com/ranok' }],
  translations: [{ locale: 'uk', siteName: 'Ранок', address: '' }],
  analyticsEnabled: true,
}

function open(): { values: SettingsFormValues, loaded: ReturnType<typeof toSnapshot> } {
  const values = fromEditState(state, ['uk', 'de'])
  return { values, loaded: toSnapshot(values) }
}

describe('Settings form: unsaved changes (024)', () => {
  it('starts clean, with an empty row for a language without a translation', () => {
    const { values, loaded } = open()
    expect(values.translations).toEqual({ uk: { siteName: 'Ранок', address: '' }, de: { siteName: '', address: '' } })
    expect(isDirty(values, loaded)).toBe(false)
  })

  it('is clean again when a value is typed back, and ignores outer spaces', () => {
    const { values, loaded } = open()
    values.siteName = 'Ranok!'
    expect(isDirty(values, loaded)).toBe(true)
    values.siteName = '  Ranok '
    expect(isDirty(values, loaded)).toBe(false)
    values.contactPhone = '   '
    values.address = 'Main street 1\r\nKyiv\n'
    expect(isDirty(values, loaded)).toBe(false)
  })

  it('compares links normalized, and a network removed and added again with the same link is no change', () => {
    const { values, loaded } = open()
    values.social = [{ network: 'instagram', url: 'instagram.com/ranok' }]
    expect(isDirty(values, loaded)).toBe(false)
    values.social = []
    expect(isDirty(values, loaded)).toBe(true)
    values.social = [{ network: 'instagram', url: 'https://instagram.com/ranok' }]
    expect(isDirty(values, loaded)).toBe(false)
  })

  it('counts a link that cannot be saved as a change, not an empty added row', () => {
    const { values, loaded } = open()
    values.social.push({ network: 'telegram', url: '  ' })
    expect(isDirty(values, loaded)).toBe(false)
    values.social[1]!.url = 'x'
    expect(isDirty(values, loaded)).toBe(true)
    values.social = [{ network: 'instagram', url: 'https://evil.com/ranok' }]
    expect(isDirty(values, loaded)).toBe(true)
  })

  it('treats a stored link emptied as removed', () => {
    const { values, loaded } = open()
    values.social[0]!.url = ''
    expect(isDirty(values, loaded)).toBe(true)
    expect(toSave(values, loaded, 3).socialLinks).toEqual([])
  })

  it('treats choosing the same logo again as no change, another one or none as a change', () => {
    const { values, loaded } = open()
    values.logoMediaId = 'logo-b'
    expect(isDirty(values, loaded)).toBe(true)
    values.logoMediaId = 'logo-a'
    expect(isDirty(values, loaded)).toBe(false)
    values.logoMediaId = null
    expect(isDirty(values, loaded)).toBe(true)
  })

  it('sees a change in a translation', () => {
    const { values, loaded } = open()
    values.translations.de!.address = 'Kiew'
    expect(isDirty(values, loaded)).toBe(true)
    values.translations.de!.address = ' '
    expect(isDirty(values, loaded)).toBe(false)
  })
})

describe('Settings form: what is saved (024)', () => {
  it('sends normalized values over the loaded revision, only the changed translations, links in network order', () => {
    const { values, loaded } = open()
    values.siteName = ' Ranok café '
    values.contactEmail = ''
    values.social = [{ network: 'telegram', url: 't.me/ranok' }, { network: 'instagram', url: 'instagram.com/ranok' }]
    values.translations.de!.siteName = ' Ranok DE '

    expect(toSave(values, loaded, 3)).toEqual({
      revision: 3,
      siteName: 'Ranok café',
      contactEmail: null,
      contactPhone: null,
      address: 'Main street 1\nKyiv',
      logoMediaId: 'logo-a',
      socialLinks: [{ network: 'instagram', url: 'https://instagram.com/ranok' }, { network: 'telegram', url: 'https://t.me/ranok' }],
      translations: [{ locale: 'de', siteName: 'Ranok DE', address: '' }],
    })
  })

  it('shows the saved snapshot as normalized form values', () => {
    const { values } = open()
    values.social = [{ network: 'telegram', url: 't.me/ranok' }, { network: 'instagram', url: ' instagram.com/ranok ' }, { network: 'youtube', url: '' }]
    const shown = fromSnapshot(toSnapshot(values))
    expect(shown.social).toEqual([
      { network: 'instagram', url: 'https://instagram.com/ranok' },
      { network: 'telegram', url: 'https://t.me/ranok' },
    ])
    expect(isDirty(shown, toSnapshot(values))).toBe(false)
  })
})

describe('Settings form: a save whose answer never came (024, S8)', () => {
  it('stays unsaved when typed back to the loaded value while a save is unconfirmed', () => {
    // 111 loaded → 222 saved, its answer lost (it may be stored) → typed back to 111.
    const { values, loaded } = open()
    values.contactPhone = '222'
    const unconfirmed = addUnconfirmed([], toSnapshot(values))
    values.contactPhone = ''
    expect(isDirty(values, loaded)).toBe(false)
    expect(hasUnsavedChanges(values, loaded, unconfirmed)).toBe(true)
    expect(hasUnsavedChanges(values, loaded, [])).toBe(false)
  })

  it('keeps each unconfirmed state once and only the last few', () => {
    const { values } = open()
    let list = addUnconfirmed([], toSnapshot(values))
    list = addUnconfirmed(list, toSnapshot(values))
    expect(list).toHaveLength(1)

    for (let i = 0; i < UNCONFIRMED_LIMIT + 3; i++) {
      values.contactPhone = String(i)
      list = addUnconfirmed(list, toSnapshot(values))
    }

    expect(list).toHaveLength(UNCONFIRMED_LIMIT)
    expect(list.at(-1)!.contactPhone).toBe(String(UNCONFIRMED_LIMIT + 2))
  })

  it('after «changed elsewhere»: saved, a retry over its own lost save, or stale', () => {
    const { values, loaded } = open()
    values.contactPhone = '222'
    const first = toSnapshot(values)
    values.contactPhone = '333'
    const second = toSnapshot(values)
    values.contactPhone = '111'
    const sent = toSnapshot(values)

    // The stored settings are what is sent now (an earlier attempt of it got in).
    expect(afterConflict(sent, sent, [])).toBe('saved')
    // One of this form's lost saves is stored: nobody else saved since.
    expect(afterConflict(first, sent, [first, second])).toBe('retry')
    expect(afterConflict(second, sent, [first, second])).toBe('retry')
    // Somebody else saved (or nothing of this form is unconfirmed): never written over.
    expect(afterConflict(loaded, sent, [first, second])).toBe('stale')
    expect(afterConflict(first, sent, [])).toBe('stale')
  })
})
