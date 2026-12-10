import { describe, expect, it } from 'vitest'
import { createAnalyticsTracker, type TrackerDeps, type TrackerWindow } from '../app/primitives/analytics-tracker'
import { cleanLocation, cleanReferrer, isAdminPath, isExcludedPath } from '../app/primitives/analytics-url'

describe('analytics URL cleaning', () => {
  it('keeps origin, path and the campaign tags only', () => {
    expect(cleanLocation('https://site.test/about?email=a@b.c&utm_source=news&utm_medium=email#top'))
      .toBe('https://site.test/about?utm_source=news&utm_medium=email')
    expect(cleanLocation('https://site.test/reset?token=secret')).toBe('https://site.test/reset')
  })

  it('passes an external referrer without its query, and never the site itself', () => {
    expect(cleanReferrer('https://www.google.com/search?q=private', 'https://site.test')).toBe('https://www.google.com/search')
    expect(cleanReferrer('https://site.test/prev', 'https://site.test')).toBe('')
    expect(cleanReferrer('', 'https://site.test')).toBe('')
  })

  it('matches admin and excluded paths by whole segments, also behind a language', () => {
    expect(isAdminPath('/admin')).toBe(true)
    expect(isAdminPath('/admin/edit/about')).toBe(true)
    expect(isAdminPath('/administrator')).toBe(false)
    expect(isExcludedPath('/account/orders', ['/account'])).toBe(true)
    expect(isExcludedPath('/accounts', ['/account'])).toBe(false)
    expect(isExcludedPath('/uk/account', ['/account'])).toBe(true)
    expect(isExcludedPath('/en-GB/account/x', ['/account/'])).toBe(true)
    expect(isExcludedPath('/uk', ['/uk/kabinet'])).toBe(false)
    expect(isExcludedPath('/uk/kabinet', ['/uk/kabinet'])).toBe(true)
  })

  it('ignores case and URL encoding of the path, as the router does', () => {
    expect(isAdminPath('/Admin')).toBe(true)
    expect(isAdminPath('/ADMIN/Settings')).toBe(true)
    expect(isAdminPath('/%61dmin/edit')).toBe(true)
    expect(isAdminPath('/%41dmin')).toBe(true)
    expect(isAdminPath('/admin%2Fx')).toBe(true)
    expect(isAdminPath('/Administrator')).toBe(false)
    expect(isAdminPath('/%61dministrator')).toBe(false)
    expect(isExcludedPath('/Account/Orders', ['/account'])).toBe(true)
    expect(isExcludedPath('/ACCOUNT', ['/Account'])).toBe(true)
    expect(isExcludedPath('/%61ccount/x', ['/account'])).toBe(true)
    expect(isExcludedPath('/UK/Account', ['/account'])).toBe(true)
    expect(isExcludedPath('/uk/%D0%BA%D0%B0%D0%B1%D1%96%D0%BD%D0%B5%D1%82', ['/uk/кабінет'])).toBe(true)
    expect(isExcludedPath('/uk/КАБІНЕТ', ['/uk/кабінет'])).toBe(true)
    expect(isExcludedPath('/Accounts', ['/account'])).toBe(false)
    expect(isExcludedPath('/about/account', ['/account'])).toBe(false)
    expect(isExcludedPath('/UK', ['/uk/kabinet'])).toBe(false)
  })

  it('treats a malformed encoding as private, so nothing is tracked for it', () => {
    expect(isAdminPath('/%E0%A4%A')).toBe(true)
    expect(isAdminPath('/about%')).toBe(true)
    expect(isExcludedPath('/about%zz', [])).toBe(true)
    expect(isExcludedPath('/%', ['/account'])).toBe(true)
  })
})

function setup(overrides: Partial<TrackerDeps> = {}) {
  const win: TrackerWindow = {}
  const calls: unknown[][] = []
  const loads: { resolve: () => void, reject: () => void }[] = []
  let staff = false
  let cookiesDeleted = 0

  const tracker = createAnalyticsTracker({
    measurementId: 'G-TEST',
    consentRequired: true,
    exclude: ['/account'],
    win,
    origin: 'https://site.test',
    referrer: 'https://www.google.com/search?q=x',
    isStaff: () => staff,
    loadScript: () => new Promise<void>((resolve, reject) => {
      loads.push({ resolve, reject })
    }),
    deleteCookies: () => {
      cookiesDeleted += 1
    },
    ...overrides,
  })

  // Record what reaches Google once the "script" defines gtag.
  function loaded() {
    win.gtag = (...args: unknown[]) => {
      calls.push(args)
    }
    loads.at(-1)!.resolve()
    return Promise.resolve().then(() => undefined)
  }

  const pageViews = () => calls.filter(call => call[0] === 'event' && call[1] === 'page_view').map(call => call[2] as Record<string, string>)

  return {
    tracker,
    win,
    calls,
    loads,
    loaded,
    pageViews,
    setStaff: (value: boolean) => {
      staff = value
    },
    cookiesDeleted: () => cookiesDeleted,
  }
}

function visit(t: ReturnType<typeof setup>['tracker'], path: string, title = path) {
  t.navigate(path, `https://site.test${path}`)
  t.flush(title)
}

describe('analytics tracker', () => {
  it('loads nothing until consent, the switch and a page are known', async () => {
    const env = setup()
    visit(env.tracker, '/')
    env.tracker.setEnabled(true)
    expect(env.loads).toHaveLength(0)

    env.tracker.setConsent('granted')
    expect(env.loads).toHaveLength(1)
    await env.loaded()
    expect(env.pageViews()).toEqual([
      { page_location: 'https://site.test/', page_referrer: 'https://www.google.com/search', page_title: '/' },
    ])
    expect(env.calls.find(call => call[0] === 'config')?.[2]).toMatchObject({ send_page_view: false, allow_google_signals: false })
  })

  // With a real GA4 property `send_page_view: false` in `config` is not enough:
  // the tag sends a second page_view unless the flag is set before `js`.
  it('turns the automatic page view off before anything else reaches the tag', async () => {
    const env = setup({ consentRequired: false })
    env.tracker.setEnabled(true)
    visit(env.tracker, '/')
    await env.loaded()
    const off = env.calls.findIndex(call => call[0] === 'set' && (call[1] as Record<string, unknown>).send_page_view === false)
    expect(off).toBe(0)
    expect(env.calls.findIndex(call => call[0] === 'js')).toBeGreaterThan(off)
    expect(env.pageViews()).toHaveLength(1)
  })

  it('does not load twice nor resend a page on a repeated consent', async () => {
    const env = setup()
    env.tracker.setEnabled(true)
    visit(env.tracker, '/')
    env.tracker.setConsent('granted')
    env.tracker.setConsent('granted')
    await env.loaded()
    env.tracker.setConsent('granted')
    expect(env.loads).toHaveLength(1)
    expect(env.pageViews()).toHaveLength(1)
  })

  it('counts A → B → A as three views with the previous page as referrer', async () => {
    const env = setup({ consentRequired: false })
    env.tracker.setEnabled(true)
    visit(env.tracker, '/a')
    await env.loaded()
    visit(env.tracker, '/b')
    visit(env.tracker, '/a')
    expect(env.pageViews().map(view => [view.page_location, view.page_referrer])).toEqual([
      ['https://site.test/a', 'https://www.google.com/search'],
      ['https://site.test/b', 'https://site.test/a'],
      ['https://site.test/a', 'https://site.test/b'],
    ])
  })

  it('sends nothing when consent is refused while the script loads', async () => {
    const env = setup()
    env.tracker.setEnabled(true)
    visit(env.tracker, '/')
    env.tracker.setConsent('granted')
    env.tracker.setConsent('denied')
    await env.loaded()
    expect(env.win['ga-disable-G-TEST']).toBe(true)
    expect(env.calls).toEqual([])
    expect(env.cookiesDeleted()).toBeGreaterThan(0)
  })

  it('blocks first, then denies, on withdrawal, and resumes on a new consent', async () => {
    const env = setup()
    env.tracker.setEnabled(true)
    visit(env.tracker, '/')
    env.tracker.setConsent('granted')
    await env.loaded()

    env.tracker.setConsent('denied')
    expect(env.win['ga-disable-G-TEST']).toBe(true)
    expect(env.calls.at(-1)).toEqual(['consent', 'update', { analytics_storage: 'denied' }])
    visit(env.tracker, '/next')
    expect(env.pageViews()).toHaveLength(1)

    env.tracker.setConsent('granted')
    expect(env.win['ga-disable-G-TEST']).toBe(false)
    expect(env.pageViews()).toHaveLength(2)
    expect(env.loads).toHaveLength(1)
  })

  it('an explicit denial wins over consent: not-required', () => {
    const env = setup({ consentRequired: false })
    env.tracker.setConsent('denied')
    env.tracker.setEnabled(true)
    visit(env.tracker, '/')
    expect(env.loads).toHaveLength(0)
  })

  it('never loads on an admin page or for staff, and stops when entering the admin', async () => {
    const admin = setup({ consentRequired: false })
    admin.tracker.setEnabled(true)
    visit(admin.tracker, '/admin/login')
    expect(admin.loads).toHaveLength(0)

    const staff = setup({ consentRequired: false })
    staff.setStaff(true)
    staff.tracker.setEnabled(true)
    visit(staff.tracker, '/')
    expect(staff.loads).toHaveLength(0)

    const site = setup({ consentRequired: false })
    site.tracker.setEnabled(true)
    visit(site.tracker, '/')
    await site.loaded()
    site.tracker.leaving('/admin/login')
    expect(site.win['ga-disable-G-TEST']).toBe(true)
    visit(site.tracker, '/admin/login')
    site.setStaff(true)
    visit(site.tracker, '/')
    expect(site.pageViews()).toHaveLength(1)
  })

  it('does not track a differently cased or malformed private path', async () => {
    const env = setup({ consentRequired: false })
    env.tracker.setEnabled(true)
    visit(env.tracker, '/')
    await env.loaded()
    const before = env.pageViews().length

    for (const path of ['/Admin/settings', '/%61dmin', '/Account/orders', '/about%zz']) {
      visit(env.tracker, path)
    }

    expect(env.pageViews()).toHaveLength(before)
    visit(env.tracker, '/Accounts')
    expect(env.pageViews()).toHaveLength(before + 1)
    expect(env.pageViews().at(-1)?.page_location).toBe('https://site.test/Accounts')
  })

  it('skips excluded paths and does not track when the switch is off or unknown', async () => {
    const env = setup({ consentRequired: false })
    env.tracker.setEnabled(true)
    visit(env.tracker, '/uk/account/orders')
    expect(env.loads).toHaveLength(0)

    const off = setup({ consentRequired: false })
    visit(off.tracker, '/')
    off.tracker.setEnabled(null)
    off.tracker.setEnabled(false)
    expect(off.loads).toHaveLength(0)
  })

  it('sets the cleaned page before the tag starts and on every page view', async () => {
    const env = setup({ consentRequired: false })
    env.tracker.setEnabled(true)
    env.tracker.navigate('/contact', 'https://site.test/contact?email=a@b.c')
    env.tracker.flush('Contact')
    await env.loaded()
    const firstSet = env.calls.findIndex(call => call[0] === 'set' && 'page_location' in (call[1] as object))
    const config = env.calls.findIndex(call => call[0] === 'config')
    expect(firstSet).toBeGreaterThanOrEqual(0)
    expect(firstSet).toBeLessThan(config)
    expect(env.calls[firstSet]![1]).toEqual({
      page_location: 'https://site.test/contact',
      page_referrer: 'https://www.google.com/search',
      page_title: 'Contact',
    })
  })

  it('stops before an excluded page, does not leak it as a referrer, and replaces the referrer', async () => {
    const env = setup({ consentRequired: false })
    env.tracker.setEnabled(true)
    visit(env.tracker, '/a')
    await env.loaded()

    env.tracker.leaving('/account/reset')
    expect(env.win['ga-disable-G-TEST']).toBe(true)
    env.tracker.navigate('/account/reset', 'https://site.test/account/reset?token=secret')
    env.tracker.flush('Reset')
    env.tracker.leaving('/b')
    visit(env.tracker, '/b')

    const sets = env.calls.filter(call => call[0] === 'set').map(call => JSON.stringify(call[1]))
    expect(sets.some(value => value.includes('account'))).toBe(false)
    expect(env.pageViews().map(view => [view.page_location, view.page_referrer])).toEqual([
      ['https://site.test/a', 'https://www.google.com/search'],
      ['https://site.test/b', 'https://site.test/a'],
    ])
    expect(env.win['ga-disable-G-TEST']).toBe(false)
  })

  it('resumes after a cancelled navigation to a private page without resending the page', async () => {
    const env = setup({ consentRequired: false })
    env.tracker.setEnabled(true)
    visit(env.tracker, '/a')
    await env.loaded()

    env.tracker.leaving('/admin/login')
    // A consent update while the navigation is pending does not restart the tag.
    env.tracker.setConsent('granted')
    expect(env.win['ga-disable-G-TEST']).toBe(true)

    env.tracker.cancelled()
    expect(env.win['ga-disable-G-TEST']).toBe(false)
    expect(env.pageViews()).toHaveLength(1)
  })
})

describe('analytics admin texts', () => {
  it('has a plain text for every block heading in both languages', async () => {
    for (const locale of ['uk', 'en']) {
      const { default: dictionary } = await import(`../app/admin/locales/${locale}.json`)
      for (const key of ['title', 'topPages', 'sources', 'devices', 'countries']) {
        expect(typeof dictionary.cms.analytics[key], `${locale}: cms.analytics.${key}`).toBe('string')
      }
    }
  })
})

describe('device colors', () => {
  it('keeps a color per device type, whatever the order', async () => {
    const { deviceColor } = await import('../app/admin/analytics-view')
    expect(['mobile', 'desktop', 'tablet', 'smart tv'].map(deviceColor))
      .toEqual(['--cms-primary', '--cms-neutral-700', '--cms-neutral-500', '--cms-neutral-300'])
    expect(deviceColor('Mobile')).toBe('--cms-primary')
  })
})
