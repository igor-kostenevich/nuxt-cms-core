import { describe, expect, it } from 'vitest'
import { resolveCmsLink, toSafeHref } from '../app/primitives/link'
import fixture from './fixtures/safe-href.json'

describe('toSafeHref', () => {
  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    '  javascript:alert(1)',
    '\u0001javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
  ])('rejects a dangerous scheme: %j', (href) => {
    expect(toSafeHref(href)).toBeNull()
  })

  it.each([
    '',
    '   ',
    'about',
    'www.example.com',
    './about',
    '?q=1',
    '/ab\u0000out',
    '/\\evil.com',
    '\\\\evil.com',
  ])('rejects what is neither an allowed scheme nor a site path: %j', (href) => {
    expect(toSafeHref(href)).toBeNull()
  })

  it.each([null, undefined, 42, {}, ['/about']])('rejects a non-string value: %j', (href) => {
    expect(toSafeHref(href)).toBeNull()
  })

  it.each([
    '/about',
    '/about#team',
    '#contacts',
    '//cdn.example.com/file.pdf',
    'https://example.com',
    'HTTP://example.com',
    'mailto:hello@example.com',
    'tel:+380441234567',
  ])('allows %j', (href) => {
    expect(toSafeHref(href)).toBe(href)
  })

  it('trims edge whitespace and drops tabs and newlines like the URL parser', () => {
    expect(toSafeHref('  /about\n')).toBe('/about')
    expect(toSafeHref('https://exa\tmple.com')).toBe('https://example.com')
  })
})

describe('resolveCmsLink', () => {
  it('returns null for an unsafe href', () => {
    expect(resolveCmsLink('javascript:alert(1)', true)).toBeNull()
  })

  it('adds target and rel only for a new tab', () => {
    expect(resolveCmsLink('/about')).toEqual({ href: '/about' })
    expect(resolveCmsLink('https://example.com', true)).toEqual({
      href: 'https://example.com',
      target: '_blank',
      rel: 'noopener noreferrer',
    })
  })
})

describe('resolveCmsLink with a link resolver (C-79)', () => {
  const localize = (href: string) => `/en${href}`

  it('maps site paths to the current locale', () => {
    expect(resolveCmsLink('/about', false, localize)).toEqual({ href: '/en/about' })
  })

  it('leaves anchors, other hosts and schemes alone', () => {
    expect(resolveCmsLink('#contact', false, localize)?.href).toBe('#contact')
    expect(resolveCmsLink('//cdn.example.com/a', false, localize)?.href).toBe('//cdn.example.com/a')
    expect(resolveCmsLink('https://example.com', false, localize)?.href).toBe('https://example.com')
    expect(resolveCmsLink('mailto:a@b.c', false, localize)?.href).toBe('mailto:a@b.c')
  })

  it('checks what the resolver returns against the allow-list again', () => {
    expect(resolveCmsLink('/about', false, () => 'javascript:alert(1)')?.href).toBe('/about')
  })
})

// The same cases as supabase/tests/database/cms_text_validation.test.sql: SQL and JS must agree (010c, C-122).
describe('toSafeHref fixture shared with cms_safe_href', () => {
  it.each(fixture.cases)('$href', ({ href, safe }) => {
    expect(toSafeHref(href)).toBe(safe)
  })
})
