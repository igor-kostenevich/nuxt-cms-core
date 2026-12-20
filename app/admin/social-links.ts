import { CMS_SOCIAL_NETWORKS, type CmsSocialNetwork } from '../types/settings'

/**
 * Social links of Settings (024, C-139): what a person types becomes the URL
 * the database accepts. The patterns are the CHECK constraints of migration
 * 20261227100000_cms_site_settings_page, character for character
 * (tests/social-links.test.ts compares them): the database is the boundary,
 * this only says what is wrong before saving. Admin only.
 */

/** The network's own domains; `www.` and mobile hosts are spelled out, nothing else matches. */
export const SOCIAL_HOSTS: Readonly<Record<CmsSocialNetwork, readonly string[]>> = {
  instagram: ['instagram.com', 'www.instagram.com'],
  facebook: ['facebook.com', 'www.facebook.com', 'm.facebook.com', 'fb.com'],
  youtube: ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'],
  tiktok: ['tiktok.com', 'www.tiktok.com'],
  telegram: ['t.me', 'telegram.me'],
}

/** Longest stored link. */
export const SOCIAL_URL_MAX = 500

// After the host: a meaningful first character (not another slash, not only a
// query or a fragment), then URL characters without spaces, quotes or brackets.
const FIRST = '[A-Za-z0-9._~%!$&()*+,;=:@-]'
const REST = '[A-Za-z0-9._~%!$&()*+,;=:@/?#-]'

/** The source of a network's pattern, as the migration spells it. */
export function socialUrlSource(network: CmsSocialNetwork): string {
  const hosts = SOCIAL_HOSTS[network].map(host => host.replaceAll('.', '\\.')).join('|')
  return `^https://(${hosts})/${FIRST}${REST}*$`
}

const PATTERNS = Object.fromEntries(
  CMS_SOCIAL_NETWORKS.map(network => [network, new RegExp(socialUrlSource(network))]),
) as Record<CmsSocialNetwork, RegExp>

/** The database would store it: matches the network's pattern and fits the length. */
export function isSocialUrl(network: CmsSocialNetwork, url: string): boolean {
  return url.length <= SOCIAL_URL_MAX && PATTERNS[network].test(url)
}

/**
 * Why a link cannot be saved: empty, not an address, another site (or a
 * port, a login part), no profile after the domain, or too long.
 */
export type SocialUrlProblem = 'empty' | 'invalid' | 'host' | 'path' | 'length'

export type SocialUrlResult = { ok: true, url: string } | { ok: false, problem: SocialUrlProblem }

const SCHEME = /^[a-z][a-z\d+.-]*:/i

/**
 * Normalizes a typed link: trimmed, `https://` added when there is no scheme,
 * `http:` raised to `https:`, then the URL as the browser spells it. Anything
 * on another host, with a login part or a port, without a profile after the
 * domain, or not matching the database's pattern is refused.
 */
export function normalizeSocialUrl(network: CmsSocialNetwork, input: string): SocialUrlResult {
  const text = input.trim()

  if (text === '') {
    return { ok: false, problem: 'empty' }
  }

  let candidate = text.replace(/^\/\//, '')

  if (!SCHEME.test(candidate)) {
    candidate = `https://${candidate}`
  } else if (/^http:/i.test(candidate)) {
    candidate = `https:${candidate.slice(5)}`
  }

  let url: URL

  try {
    url = new URL(candidate)
  } catch {
    return { ok: false, problem: 'invalid' }
  }

  if (url.protocol !== 'https:') {
    return { ok: false, problem: 'invalid' }
  }

  if (url.username || url.password || url.port || !SOCIAL_HOSTS[network].includes(url.hostname)) {
    return { ok: false, problem: 'host' }
  }

  if (url.pathname === '/' || url.pathname === '') {
    return { ok: false, problem: 'path' }
  }

  const href = url.href

  if (href.length > SOCIAL_URL_MAX) {
    return { ok: false, problem: 'length' }
  }

  return isSocialUrl(network, href) ? { ok: true, url: href } : { ok: false, problem: 'invalid' }
}
