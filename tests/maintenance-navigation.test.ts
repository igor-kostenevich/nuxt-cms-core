import { describe, expect, it, vi } from 'vitest'
import { createNavigationFlagCheck, maintenanceNavigationAction, sameOriginReload } from '../app/primitives/maintenance-navigation'

// Open tabs of a closed site (025): which navigations are checked, and how often.

const route = (fullPath: string) => {
  const [withoutHash, hash = ''] = fullPath.split('#')
  return { path: withoutHash!.split('?')[0]!, fullPath, hash: hash ? `#${hash}` : '' }
}

describe('maintenanceNavigationAction', () => {
  const visitor = (to: string, from: string | null, hydrating = false) =>
    maintenanceNavigationAction({ to: route(to), from: from === null ? null : route(from), hydrating, member: false })
  const member = (to: string, from: string | null) =>
    maintenanceNavigationAction({ to: route(to), from: from === null ? null : route(from), hydrating: false, member: true })

  it('does nothing on hydration and under /admin', () => {
    expect(visitor('/about', '/', true)).toBe('none')
    expect(visitor('/admin/pages', '/')).toBe('none')
    expect(member('/admin', '/about')).toBe('none')
  })

  it('treats /admin in another case as the site, as the server gate does (review 025, X-7)', () => {
    expect(visitor('/ADMIN/about', '/')).toBe('check')
    expect(member('/Admin/about', '/')).toBe('reload')
  })

  it('MNT-NAV-01: does nothing on a change of the hash only', () => {
    expect(visitor('/about#team', '/about')).toBe('none')
    expect(visitor('/about?x=1#a', '/about?x=1#b')).toBe('none')
    expect(member('/about#team', '/about')).toBe('none')
  })

  it('MNT-TAB-01: a visitor\'s tab checks on a change of the path or the query', () => {
    expect(visitor('/blog', '/about')).toBe('check')
    expect(visitor('/blog?page=2', '/blog')).toBe('check')
  })

  it('leaves the path of a prerendered file alone: a reload would bring the same file back (review 025, C-7, X-9)', () => {
    const opened = { hydrating: false, prerenderedPath: '/about' }
    expect(maintenanceNavigationAction({ ...opened, to: route('/about?utm_source=x'), from: route('/about'), member: false })).toBe('none')
    // Other pages of a hybrid site are still checked.
    expect(maintenanceNavigationAction({ ...opened, to: route('/blog'), from: route('/about'), member: false })).toBe('check')
    expect(maintenanceNavigationAction({ ...opened, to: route('/blog'), from: route('/about'), member: true })).toBe('reload')
  })

  it('MNT-NAV-03: a member reloads on a change of the path, keeps a change of the query in the page', () => {
    expect(member('/blog', '/about')).toBe('reload')
    expect(member('/blog?q=cake', '/blog')).toBe('none')
    expect(member('/blog?q=cake&page=2', '/blog?q=cake')).toBe('none')
    expect(member('/blog?page=2#top', '/blog')).toBe('none')
    expect(member('/about?q=1', '/blog?q=1')).toBe('reload')
  })
})

describe('createNavigationFlagCheck', () => {
  it('reads at most once per 15 s and keeps the last answer', async () => {
    let time = 0
    const read = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const check = createNavigationFlagCheck(read, () => time)

    expect(await check()).toBe(false)
    time = 14_999
    expect(await check()).toBe(false)
    time = 15_000
    expect(await check()).toBe(true)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('treats a failed read as open', async () => {
    const check = createNavigationFlagCheck(async () => {
      throw new Error('offline')
    })
    expect(await check()).toBe(false)
  })
})

describe('sameOriginReload', () => {
  const origin = 'https://site.test'

  it('reloads on this site, with the base of the app', () => {
    expect(sameOriginReload('/about?page=2#top', origin)).toBe('https://site.test/about?page=2#top')
    expect(sameOriginReload('/shop/about', origin)).toBe('https://site.test/shop/about')
  })

  it('never leaves for another host (review 025, X-8)', () => {
    expect(sameOriginReload('//evil.test/x?page=2', origin)).toBeNull()
    expect(sameOriginReload('https://evil.test/x', origin)).toBeNull()
  })
})

