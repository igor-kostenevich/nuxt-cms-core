import { describe, expect, it } from 'vitest'
import { chooseMaintenanceLocale, localeCandidate, textDirection } from '../server/cms/maintenance/locale'
import { renderMaintenancePage, type MaintenancePageView } from '../server/cms/maintenance/page'
import { CORE_MAINTENANCE_TEXTS, resolveMaintenanceTexts } from '../server/cms/maintenance/texts'

// The maintenance page (025): language, texts, direction, escaping.

const view: MaintenancePageView = {
  locale: 'en',
  dir: 'ltr',
  texts: CORE_MAINTENANCE_TEXTS.en,
  siteName: 'Bakery',
  logoUrl: 'https://cdn.example.test/logo.png',
  phone: '+380 44 123 45 67',
  email: 'hello@example.test',
  socialLinks: [{ network: 'instagram', url: 'https://instagram.com/bakery' }],
}

describe('maintenance locale', () => {
  it('takes the first segment when it looks like a language code', () => {
    expect(localeCandidate('/uk/about')).toBe('uk')
    expect(localeCandidate('/en-GB')).toBe('en-GB')
    expect(localeCandidate('/about')).toBeNull()
    expect(localeCandidate('/')).toBeNull()
  })

  it('uses a candidate only when it is an active language, then the default, then bootstrap', () => {
    const languages = { active: ['en', 'uk'], defaultLocale: 'en' }
    expect(chooseMaintenanceLocale(['de', 'uk'], languages, 'en')).toBe('uk')
    expect(chooseMaintenanceLocale([null, 'pl'], languages, 'en')).toBe('en')
    expect(chooseMaintenanceLocale(['uk'], { active: [], defaultLocale: null }, 'uk')).toBe('uk')
    expect(chooseMaintenanceLocale(['pl'], { active: [], defaultLocale: null }, 'en')).toBe('en')
  })

  it('knows right-to-left languages by the code', () => {
    expect(textDirection('ar')).toBe('rtl')
    expect(textDirection('he')).toBe('rtl')
    expect(textDirection('fa')).toBe('rtl')
    expect(textDirection('uk')).toBe('ltr')
    expect(textDirection('az-Arab')).toBe('rtl')
  })
})

describe('maintenance texts', () => {
  it('prefers the site texts, filling a gap from Core', () => {
    const resolved = resolveMaintenanceTexts('uk', 'en', { uk: { title: 'Зачинено' } })
    expect(resolved).toEqual({ locale: 'uk', texts: { ...CORE_MAINTENANCE_TEXTS.uk, title: 'Зачинено' }, fellBack: false })
  })

  it('serves a regional variant from its base language', () => {
    expect(resolveMaintenanceTexts('en-GB', 'uk', {}).locale).toBe('en')
  })

  it('MNT-LOCALE-01: a language without texts shows the default language, then English', () => {
    expect(resolveMaintenanceTexts('pl', 'uk', {})).toMatchObject({ locale: 'uk', fellBack: false })
    expect(resolveMaintenanceTexts('pl', 'de', { de: { title: 'Zu' } })).toMatchObject({ locale: 'en', fellBack: true })
    expect(resolveMaintenanceTexts('de', 'pl', { de: { title: 'a', description: 'b', teamLogin: 'c' } })).toMatchObject({ locale: 'de' })
  })
})

describe('renderMaintenancePage', () => {
  it('renders a self-contained page without scripts, noindex or analytics', () => {
    const html = renderMaintenancePage(view)
    expect(html).toContain('<html lang="en" dir="ltr">')
    expect(html).toContain('<h1>The site is temporarily unavailable</h1>')
    expect(html).toContain('<p class="site">Bakery</p>')
    expect(html).toContain('<img class="logo" src="https://cdn.example.test/logo.png" alt="">')
    expect(html).toContain('href="tel:+380441234567"')
    expect(html).toContain('href="mailto:hello@example.test"')
    expect(html).toContain('>Instagram</a>')
    expect(html).toContain('<a href="/admin/login">Team sign-in</a>')
    expect(html).not.toMatch(/<script|noindex|gtag|googletagmanager/i)
  })

  it('escapes stored values and drops unsafe links', () => {
    const html = renderMaintenancePage({
      ...view,
      siteName: '<script>alert(1)</script>',
      logoUrl: 'javascript:alert(1)',
      email: 'x@y"><img src=x>',
      socialLinks: [{ network: 'facebook', url: 'javascript:alert(1)' }],
    })
    expect(html).not.toContain('<script>alert')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('<img src=x>')
    expect(html).not.toContain('Facebook')
    expect(html).not.toContain('class="logo"')
  })

  it('hides empty contacts and the logo, keeps the name; RTL sets dir', () => {
    const html = renderMaintenancePage({ ...view, logoUrl: null, phone: null, email: null, socialLinks: [], locale: 'ar', dir: 'rtl' })
    expect(html).not.toContain('class="contacts"')
    expect(html).not.toContain('<img')
    expect(html).toContain('<p class="site">Bakery</p>')
    expect(html).toContain('dir="rtl"')
  })

  it('MNT-RTL-01: keeps the phone and the email left to right on an RTL page', () => {
    const html = renderMaintenancePage({ ...view, locale: 'ar', dir: 'rtl' })
    expect(html).toContain('<html lang="ar" dir="rtl">')
    expect(html).toMatch(/<a href="tel:[^"]+" dir="ltr">\+380 44 123 45 67<\/a>/)
    expect(html).toMatch(/<a href="mailto:[^"]+" dir="ltr">/)
  })

  it('renders without a known name', () => {
    const html = renderMaintenancePage({ ...view, siteName: null })
    expect(html).not.toContain('class="site"')
    expect(html).toContain('<title>The site is temporarily unavailable</title>')
  })
})
