import { describe, expect, it } from 'vitest'
import { classifyMaintenanceRequest, normalizeRequestPath, refusedRenderStatus } from '../server/cms/maintenance/classify'

// The gate (025): a wrong `pass` opens a closed site, so only addresses the
// router reads the same way pass; anything ambiguous is a page.

const options = { assets: new Set(['/favicon.ico', '/images/logo.png', '/my%20file.pdf', '/my file.pdf']), buildAssetsDir: '/_nuxt/' }
const kind = (path: string, extra: Partial<typeof options & { dev: boolean }> = {}) =>
  classifyMaintenanceRequest(path, { ...options, ...extra })

describe('normalizeRequestPath', () => {
  it('drops the query, repeated and trailing slashes, keeps case', () => {
    expect(normalizeRequestPath('/Blog//Post/?a=1#x')).toBe('/Blog/Post')
    expect(normalizeRequestPath('/')).toBe('/')
  })

  it('refuses addresses that could mean another one', () => {
    for (const path of ['//evil.com', '/admin/../about', '/admin/%2e%2e/about', '/admin%2Fsettings', '/a%5cb', '/a\\b', '/./x', '/x/%2E', 'relative', '/%E0%A4%A']) {
      expect(normalizeRequestPath(path), path).toBeNull()
    }
  })
})

describe('classifyMaintenanceRequest', () => {
  it('passes the admin on a segment boundary, in lower case only', () => {
    expect(kind('/admin')).toBe('pass')
    expect(kind('/admin/')).toBe('pass')
    // With case-sensitive routing a site page could answer it (review 025, X-6).
    expect(kind('/ADMIN/settings')).toBe('page')
    expect(kind('/Admin/about')).toBe('page')
    expect(kind('/admin//login')).toBe('pass')
    expect(kind('/administer')).toBe('page')
    expect(kind('/adminx/settings')).toBe('page')
  })

  it('never decodes into a passing prefix', () => {
    expect(kind('/%61dmin')).toBe('page')
    expect(kind('/admin%2Fsettings')).toBe('page')
    expect(kind('/admin/..%2Fabout')).toBe('page')
    expect(kind('/admin/../about')).toBe('page')
    expect(kind('//admin')).toBe('page')
  })

  it('passes /api, build assets, robots.txt and .well-known', () => {
    expect(kind('/api/cms/forms/contact')).toBe('pass')
    expect(kind('/api/_nuxt_icon/lucide.json')).toBe('pass')
    expect(kind('/_nuxt/entry.abc.js')).toBe('pass')
    expect(kind('/robots.txt')).toBe('pass')
    expect(kind('/.well-known/security.txt')).toBe('pass')
    expect(kind('/apix')).toBe('page')
  })

  it('passes exact public files only, not routes that look like files', () => {
    expect(kind('/favicon.ico')).toBe('pass')
    expect(kind('/images/logo.png')).toBe('pass')
    expect(kind('/my%20file.pdf')).toBe('pass')
    expect(kind('/images/other.png')).toBe('page')
    expect(kind('/sitemap.xml')).toBe('page')
    expect(kind('/blog/post.html')).toBe('page')
  })

  it('closes pages, payloads, islands and server routes outside /api', () => {
    for (const path of ['/', '/about', '/uk/blog/post', '/missing', '/blog/_payload.json', '/__nuxt_island/X.json', '/hooks/payments']) {
      expect(kind(path), path).toBe('page')
    }
  })

  it('passes the service paths of the dev server only in dev', () => {
    expect(kind('/__nuxt_devtools__/client', { dev: true })).toBe('pass')
    expect(kind('/@vite/client', { dev: true })).toBe('pass')
    expect(kind('/__nuxt_devtools__/client')).toBe('page')
    expect(kind('/@vite/client')).toBe('page')
  })
})

describe('refusedRenderStatus', () => {
  it('MNT-ROUTES-02: a missing robots.txt or /.well-known file is a plain 404, anything else the closed site', () => {
    expect(refusedRenderStatus('/robots.txt')).toBe(404)
    expect(refusedRenderStatus('/robots.txt?x=1')).toBe(404)
    expect(refusedRenderStatus('/.well-known/security.txt')).toBe(404)
    expect(refusedRenderStatus('/.well-known')).toBe(404)
    expect(refusedRenderStatus('/api/about')).toBe(503)
    expect(refusedRenderStatus('/robots.txt/x')).toBe(503)
    expect(refusedRenderStatus('/.well-knownx')).toBe(503)
    expect(refusedRenderStatus('/%2e%2e/robots.txt')).toBe(503)
  })
})

