import type { CmsSocialLink, CmsSocialNetwork } from '../../../app/types/settings'
import { toSafeHref } from '../../../app/primitives/link'
import { LOGIN_PATH } from '../../../app/auth/paths'
import type { MaintenanceTextSet } from './texts'

/**
 * The page visitors see while the site is closed (025, C-140): one
 * self-contained HTML document — no script, no Vue app of the site, no
 * external stylesheet, no analytics. Every value from the database is
 * escaped; links go through the href allow-list (C-49).
 */

export interface MaintenancePageView {
  /** The language of the texts. */
  locale: string
  dir: 'ltr' | 'rtl'
  texts: MaintenanceTextSet
  /** Null only when the settings could not be read and no name is known. */
  siteName: string | null
  logoUrl: string | null
  phone: string | null
  email: string | null
  socialLinks: CmsSocialLink[]
}

const NETWORK_NAMES: Record<CmsSocialNetwork, string> = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  youtube: 'YouTube',
  tiktok: 'TikTok',
  telegram: 'Telegram',
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  '\'': '&#39;',
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => ESCAPES[char]!)
}

/** An absolute http(s) URL that passes the allow-list, else null. */
function webUrl(value: string | null | undefined): string | null {
  const href = toSafeHref(value)
  return href && /^https?:\/\//i.test(href) ? href : null
}

function phoneHref(phone: string): string | null {
  const digits = phone.replace(/[^\d+]/g, '')
  return /\d/.test(digits) ? toSafeHref(`tel:${digits}`) : null
}

function emailHref(email: string): string | null {
  // A stored address is checked by the database; anything with a character
  // that could leave the mailto: URL is shown as text only.
  return /^[^\s<>"'?#&\\]+@[^\s<>"'?#&\\]+$/.test(email) ? toSafeHref(`mailto:${email}`) : null
}

const STYLE = `
*,*::before,*::after{box-sizing:border-box}
html{color-scheme:light}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:32px 20px;
background:#f6f7f9;color:#1f2329;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}
main{width:100%;max-width:560px;text-align:center}
.logo{display:block;margin:0 auto 16px;max-width:200px;max-height:80px;width:auto;height:auto;object-fit:contain}
.site{margin:0 0 28px;font-size:18px;font-weight:600;overflow-wrap:anywhere}
h1{margin:0 0 12px;font-size:28px;line-height:1.25;font-weight:700;overflow-wrap:anywhere}
.lead{margin:0 0 28px;color:#4a515c;overflow-wrap:anywhere}
.contacts{margin:0 0 32px;padding:0;list-style:none;display:flex;flex-wrap:wrap;justify-content:center;gap:8px 20px}
a{color:#1f4fd1;text-decoration:underline;text-underline-offset:2px;overflow-wrap:anywhere}
a:focus-visible{outline:2px solid #1f4fd1;outline-offset:2px;border-radius:2px}
.team{font-size:14px}
.team a{color:#6b7280}
@media (max-width:480px){h1{font-size:23px}.site{margin-bottom:20px}.contacts{flex-direction:column;gap:6px}}
`.trim().replace(/\n/g, '')

export function renderMaintenancePage(view: MaintenancePageView): string {
  const siteName = view.siteName?.trim() || null
  const logo = webUrl(view.logoUrl)
  const contacts: string[] = []

  // A phone number and an email read left to right in any language: on an RTL
  // page the groups of «+380 44 123 45 67» would otherwise come out reversed.
  if (view.phone) {
    const href = phoneHref(view.phone)
    contacts.push(href ? `<a href="${escapeHtml(href)}" dir="ltr">${escapeHtml(view.phone)}</a>` : `<span dir="ltr">${escapeHtml(view.phone)}</span>`)
  }

  if (view.email) {
    const href = emailHref(view.email)
    contacts.push(href ? `<a href="${escapeHtml(href)}" dir="ltr">${escapeHtml(view.email)}</a>` : `<span dir="ltr">${escapeHtml(view.email)}</span>`)
  }

  for (const link of view.socialLinks) {
    const href = webUrl(link.url)

    if (href && Object.hasOwn(NETWORK_NAMES, link.network)) {
      contacts.push(`<a href="${escapeHtml(href)}" rel="noopener noreferrer">${NETWORK_NAMES[link.network]}</a>`)
    }
  }

  const title = siteName ? `${view.texts.title} — ${siteName}` : view.texts.title

  return [
    '<!DOCTYPE html>',
    `<html lang="${escapeHtml(view.locale)}" dir="${view.dir}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light">',
    `<title>${escapeHtml(title)}</title>`,
    `<style>${STYLE}</style>`,
    '</head>',
    '<body>',
    '<main>',
    // Decorative: the name is always written next to it, so a screen reader
    // does not read it twice and a broken image shows no caption.
    logo ? `<img class="logo" src="${escapeHtml(logo)}" alt="">` : '',
    siteName ? `<p class="site">${escapeHtml(siteName)}</p>` : '',
    `<h1>${escapeHtml(view.texts.title)}</h1>`,
    `<p class="lead">${escapeHtml(view.texts.description)}</p>`,
    contacts.length > 0 ? `<ul class="contacts">${contacts.map(item => `<li>${item}</li>`).join('')}</ul>` : '',
    `<p class="team"><a href="${LOGIN_PATH}">${escapeHtml(view.texts.teamLogin)}</a></p>`,
    '</main>',
    '</body>',
    '</html>',
  ].filter(Boolean).join('\n')
}
