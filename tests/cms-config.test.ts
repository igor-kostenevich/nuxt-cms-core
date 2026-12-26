import { describe, expect, it } from 'vitest'
import { defaultCmsConfig, resolveCmsConfig, type CmsConfig } from '../src/config'

describe('resolveCmsConfig', () => {
  it('falls back to defaults without a config file', () => {
    expect(resolveCmsConfig()).toMatchObject({ config: defaultCmsConfig, ignored: [] })
  })

  it('keeps known keys with the right type', () => {
    expect(resolveCmsConfig({ debug: true, defaultLocale: 'uk' }).config).toEqual({
      debug: true,
      defaultLocale: 'uk',
      editor: { historyLimit: 100 },
      auth: { siteAccounts: false },
      analytics: { consent: 'required', timeZone: 'UTC', exclude: [] },
    })
  })

  // 015 (C-134): whether the site's own visitors share the Supabase Auth.
  it('reads auth.siteAccounts as a boolean and ignores other types', () => {
    expect(resolveCmsConfig({ auth: { siteAccounts: true } }).config.auth).toEqual({ siteAccounts: true })
    expect(resolveCmsConfig({ auth: { siteAccounts: 'yes' as unknown as boolean } })).toMatchObject({
      config: defaultCmsConfig,
      ignored: [{ key: 'auth.siteAccounts', reason: 'type' }],
    })
  })

  // A wrong locale would match no content and silently render defaults everywhere.
  it.each(['uk', 'en-GB', 'zh-Hant', 'es-419'])('accepts canonical locale %s', (locale) => {
    expect(resolveCmsConfig({ defaultLocale: locale })).toMatchObject({
      config: { ...defaultCmsConfig, defaultLocale: locale },
      ignored: [],
    })
  })

  it.each(['UK', 'en-gb', 'uk_UA', 'english', ''])('rejects locale %j with a format reason', (locale) => {
    expect(resolveCmsConfig({ defaultLocale: locale })).toMatchObject({
      config: defaultCmsConfig,
      ignored: [{ key: 'defaultLocale', reason: 'format' }],
    })
  })

  // The result ships in the client bundle, so nothing Core does not know may pass.
  it('drops unknown keys and values of the wrong type', () => {
    const config = {
      debug: () => true,
      secretToken: 'do-not-ship',
    } as unknown as CmsConfig

    expect(resolveCmsConfig(config)).toMatchObject({
      config: defaultCmsConfig,
      ignored: [
        { key: 'debug', reason: 'type' },
        { key: 'secretToken', reason: 'unknown' },
      ],
    })
  })

  it('merges the editor group key by key', () => {
    expect(resolveCmsConfig({ editor: { historyLimit: 30 } })).toMatchObject({
      config: { ...defaultCmsConfig, editor: { historyLimit: 30 } },
      ignored: [],
    })
    expect(resolveCmsConfig({ editor: {} }).config.editor).toEqual({ historyLimit: 100 })
  })

  it.each([0, 501, 2.5])('rejects historyLimit %j with a format reason', (historyLimit) => {
    expect(resolveCmsConfig({ editor: { historyLimit } })).toMatchObject({
      config: defaultCmsConfig,
      ignored: [{ key: 'editor.historyLimit', reason: 'format' }],
    })
  })

  it('reports unknown and mistyped nested keys with their dotted path', () => {
    const config = { editor: { historyLimit: '50', autosave: true } } as unknown as CmsConfig

    expect(resolveCmsConfig(config).ignored).toEqual([
      { key: 'editor.historyLimit', reason: 'type' },
      { key: 'editor.autosave', reason: 'unknown' },
    ])
    expect(resolveCmsConfig({ editor: 'big' } as unknown as CmsConfig).ignored).toEqual([
      { key: 'editor', reason: 'type' },
    ])
  })

  it('keeps valid analytics settings', () => {
    const analytics = { consent: 'not-required', timeZone: 'America/New_York', exclude: ['/account', '/checkout/pay'] } as const
    expect(resolveCmsConfig({ analytics: { ...analytics, exclude: [...analytics.exclude] } })).toMatchObject({
      config: { ...defaultCmsConfig, analytics: { ...analytics, exclude: [...analytics.exclude] } },
      ignored: [],
    })
  })

  it('drops invalid analytics settings with a format reason', () => {
    const result = resolveCmsConfig({
      analytics: { consent: 'maybe', timeZone: 'Mars/Base', exclude: ['account', '/'] },
    } as unknown as CmsConfig)
    expect(result.config.analytics).toEqual(defaultCmsConfig.analytics)
    expect(result.ignored).toEqual([
      { key: 'analytics.consent', reason: 'format' },
      { key: 'analytics.timeZone', reason: 'format' },
      { key: 'analytics.exclude', reason: 'format' },
    ])
  })

  describe('maintenance.texts (025)', () => {
    it('keeps valid texts server-side and out of the shipped config', () => {
      const result = resolveCmsConfig({
        maintenance: { texts: { de: { title: ' Geschlossen ', description: 'Bald zurück.', teamLogin: 'Team' } } },
      })

      expect(result.server.maintenanceTexts).toEqual({ de: { title: 'Geschlossen', description: 'Bald zurück.', teamLogin: 'Team' } })
      expect(result.config).toEqual(defaultCmsConfig)
      expect(JSON.stringify(result.config)).not.toContain('Geschlossen')
      expect(result.ignored).toEqual([])
    })

    it('drops bad codes, unknown keys, empty or too long texts, keeping the rest', () => {
      const result = resolveCmsConfig({
        maintenance: {
          texts: {
            'en-gb': { title: 'x' },
            'fr': { title: 'Fermé', subtitle: 'x', description: '', teamLogin: 'y'.repeat(61) },
            'pl': 'closed',
          },
          schedule: true,
        },
      } as unknown as CmsConfig)

      expect(result.server.maintenanceTexts).toEqual({ fr: { title: 'Fermé' } })
      expect(result.ignored).toEqual([
        { key: 'maintenance.texts.en-gb', reason: 'format' },
        { key: 'maintenance.texts.fr.subtitle', reason: 'unknown' },
        { key: 'maintenance.texts.fr.description', reason: 'format' },
        { key: 'maintenance.texts.fr.teamLogin', reason: 'format' },
        { key: 'maintenance.texts.pl', reason: 'type' },
        { key: 'maintenance.schedule', reason: 'unknown' },
      ])
    })

    it('reports a maintenance value of the wrong type', () => {
      expect(resolveCmsConfig({ maintenance: 'off' } as unknown as CmsConfig).ignored).toEqual([{ key: 'maintenance', reason: 'type' }])
    })
  })
})
