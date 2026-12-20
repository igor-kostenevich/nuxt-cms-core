import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CmsDataError } from '../app/data/errors'
import { createSettingsRepository } from '../app/data/repositories/settings.repository'
import { toCmsDataError } from '../app/data/supabase'
import type { SiteSettingsSave } from '../app/types/settings'

vi.mock('#imports', () => ({ useRuntimeConfig: vi.fn() }))

const calls: { method: string, args: unknown[] }[] = []
/** Answers of the requests, in order: `.single()`, `.rpc()` and an awaited chain each take the next. */
let responses: { data: unknown, error: unknown }[] = []

function next() {
  return Promise.resolve(responses.shift() ?? { data: null, error: null })
}

// Records the PostgREST chain. A chain resolves when it is awaited (`then`),
// at `.single()` or at `.rpc()`.
const builder: Record<string, unknown> = new Proxy({}, {
  get(_target, method: string) {
    if (method === 'then') {
      return (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => next().then(resolve, reject)
    }

    return (...args: unknown[]) => {
      calls.push({ method, args })
      return method === 'single' || method === 'rpc' ? next() : builder
    }
  },
})

vi.mock('../app/data/supabase-auth', () => ({
  getSupabaseAuthClient: () => builder,
}))

function postgrestError(code: string) {
  return { code, message: 'rejected', details: '', hint: '' }
}

const save: SiteSettingsSave = {
  revision: 4,
  siteName: 'Site',
  contactEmail: null,
  contactPhone: '+380 44 123 45 67',
  address: 'Main street 1\nKyiv',
  logoMediaId: null,
  socialLinks: [{ network: 'telegram', url: 'https://t.me/site' }, { network: 'instagram', url: 'https://instagram.com/site' }],
  translations: [{ locale: 'uk', siteName: 'Сайт', address: 'Київ' }],
}

async function saveError(): Promise<CmsDataError> {
  const error = await createSettingsRepository().save(save).catch((cause: unknown) => cause)
  expect(error).toBeInstanceOf(CmsDataError)
  return error as CmsDataError
}

beforeEach(() => {
  calls.length = 0
  responses = []
})

describe('SettingsRepository.save (024)', () => {
  it('saves the whole form through one function and returns the new revision', async () => {
    responses = [{ data: 5, error: null }]

    await expect(createSettingsRepository().save(save)).resolves.toBe(5)

    expect(calls).toEqual([{
      method: 'rpc',
      args: ['cms_site_settings_save', {
        expected_revision: 4,
        new_site_name: 'Site',
        new_contact_email: null,
        new_contact_phone: '+380 44 123 45 67',
        new_address: 'Main street 1\nKyiv',
        new_logo_media_id: null,
        new_instagram_url: 'https://instagram.com/site',
        new_facebook_url: null,
        new_youtube_url: null,
        new_tiktok_url: null,
        new_telegram_url: 'https://t.me/site',
        new_translations: [{ locale: 'uk', site_name: 'Сайт', address: 'Київ' }],
      }],
    }])
  })

  it.each([
    ['CMSCH', 'changed'],
    ['P0002', 'not_found'],
    ['42501', 'permission_denied'],
    ['22023', 'validation'],
    ['23514', 'validation'],
  ])('maps %s to %s', async (code, expected) => {
    responses = [{ data: null, error: postgrestError(code) }]
    expect((await saveError()).code).toBe(expected)
  })
})

describe('SettingsRepository.getForEdit (024)', () => {
  it('reads the record, then the translations, with the stored logo id and the links in network order', async () => {
    responses = [
      {
        data: {
          revision: 7,
          site_name: 'Site',
          contact_email: 'hello@example.test',
          contact_phone: null,
          address: 'Kyiv',
          instagram_url: null,
          facebook_url: 'https://facebook.com/site',
          youtube_url: null,
          tiktok_url: null,
          telegram_url: 'https://t.me/site',
          analytics_enabled: true,
          logo_media_id: 'gone-id',
          logo: null,
        },
        error: null,
      },
      { data: [{ locale: 'uk', site_name: 'Сайт', address: '' }], error: null },
    ]

    await expect(createSettingsRepository().getForEdit()).resolves.toEqual({
      revision: 7,
      siteName: 'Site',
      contactEmail: 'hello@example.test',
      contactPhone: null,
      address: 'Kyiv',
      logoMediaId: 'gone-id',
      logo: null,
      socialLinks: [{ network: 'facebook', url: 'https://facebook.com/site' }, { network: 'telegram', url: 'https://t.me/site' }],
      translations: [{ locale: 'uk', siteName: 'Сайт', address: '' }],
      analyticsEnabled: true,
    })

    expect(calls.filter(call => call.method === 'from').map(call => call.args[0]))
      .toEqual(['cms_site_settings', 'cms_site_settings_translations'])
  })

  it('does not read the translations when the record fails', async () => {
    responses = [{ data: null, error: postgrestError('42501') }]

    await expect(createSettingsRepository().getForEdit()).rejects.toMatchObject({ code: 'permission_denied' })
    expect(calls.filter(call => call.method === 'from')).toHaveLength(1)
  })
})

describe('SettingsRepository.setAnalyticsEnabled', () => {
  it('writes only the switch', async () => {
    responses = [{
      data: {
        site_name: 'Site', contact_email: null, contact_phone: null, address: null,
        instagram_url: null, facebook_url: null, youtube_url: null, tiktok_url: null, telegram_url: null,
        maintenance_mode: false, analytics_enabled: false, logo: null, favicon: null,
      },
      error: null,
    }]

    await expect(createSettingsRepository().setAnalyticsEnabled(false)).resolves.toMatchObject({ analyticsEnabled: false, socialLinks: [] })
    expect(calls.find(call => call.method === 'update')?.args).toEqual([{ analytics_enabled: false }])
  })

  it('gives the site only links that pass the href allow-list as https', async () => {
    responses = [{
      data: {
        site_name: 'Site', contact_email: null, contact_phone: null, address: null,
        instagram_url: 'javascript:alert(1)', facebook_url: 'https://facebook.com/site', youtube_url: 'http://youtube.com/@site',
        tiktok_url: null, telegram_url: '//t.me/site',
        maintenance_mode: false, analytics_enabled: true, logo: null, favicon: null,
      },
      error: null,
    }]

    await expect(createSettingsRepository().setAnalyticsEnabled(true)).resolves.toMatchObject({
      socialLinks: [{ network: 'facebook', url: 'https://facebook.com/site' }],
    })
  })

  // RLS does not raise on update: a rejected write just matches zero rows.
  it('reports zero updated rows as permission_denied', async () => {
    responses = [{ data: null, error: postgrestError('PGRST116') }]
    await expect(createSettingsRepository().setAnalyticsEnabled(true)).rejects.toMatchObject({ code: 'permission_denied' })
  })
})

describe('toCmsDataError', () => {
  it.each([
    ['PGRST116', 'not_found'],
    ['42501', 'permission_denied'],
    // 023: a refused session token is not an RLS refusal.
    ['PGRST301', 'auth_rejected'],
    ['PGRST303', 'auth_rejected'],
    ['P0002', 'not_found'],
    ['23514', 'validation'],
    ['23502', 'validation'],
    ['23503', 'validation'],
    ['CMSCF', 'conflict'],
    ['CMSLK', 'locked'],
    ['CMSLL', 'lock_lost'],
    ['CMSMU', 'media_in_use'],
    ['CMSSL', 'slug_taken'],
    ['CMSCH', 'changed'],
    ['08006', 'unknown'],
    ['constructor', 'unknown'],
  ])('maps %s to %s and keeps the backend error as cause', (code, expected) => {
    const backend = postgrestError(code)
    const error = toCmsDataError(backend, 'Context')

    expect(error.code).toBe(expected)
    expect(error.data).toEqual({ cmsCode: expected })
    expect(error.message).toBe('Context: rejected')
    expect(error.cause).toBe(backend)
  })
})
