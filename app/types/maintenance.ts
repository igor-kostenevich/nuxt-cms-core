import type { H3Event } from 'h3'
import type { SiteSettings } from './settings'

// Site availability (025, C-140): the server hooks a site may use from a Nitro
// plugin while the site is closed for visitors. None of them runs while the
// site is open.

/**
 * `cms:maintenance:request` — called for each request while the site is
 * closed, after Core classified it. `kind` is what Core decided: `pass` goes
 * on (the admin, `/api/**`, build assets, files of `public/`, `robots.txt`,
 * `/.well-known/**`); `page` shows the maintenance page to anyone who is not
 * an active CMS member. Set `decision` to let a path of the site through
 * (a webhook or a callback outside `/api`), or to close one Core lets pass.
 * Keep it fast: it runs on every request while the site is closed.
 */
export interface CmsMaintenanceRequestContext {
  event: H3Event
  /** The path as sent, without the query. */
  readonly path: string
  readonly kind: 'pass' | 'page'
  decision: 'pass' | 'gate'
}

/**
 * `cms:maintenance:locale` — picks the language of the maintenance page, e.g.
 * from a cookie or a domain. Used only when it is an active language of the
 * site; otherwise the first segment of the path, then the default language.
 */
export interface CmsMaintenanceLocaleContext {
  event: H3Event
  readonly path: string
  locale: string | null
}

/**
 * `cms:maintenance:render` — the site's own HTML for the maintenance page.
 * Leave `html` null to keep the page of Core. Status 503, `Retry-After` and
 * `Cache-Control` stay with Core. Every value put into the HTML must be escaped:
 * settings come from the database. Translations need no hook
 * (`maintenance.texts` in `cms.config.ts`).
 */
export interface CmsMaintenanceRenderContext {
  event: H3Event
  /** The language of the texts below. */
  readonly locale: string
  readonly dir: 'ltr' | 'rtl'
  readonly texts: Readonly<{ title: string, description: string, teamLogin: string }>
  /** Null when the settings could not be read. */
  readonly settings: Readonly<SiteSettings> | null
  /** True for the preview of a CMS member (`200`, noindex), false for visitors (`503`). */
  readonly preview: boolean
  html: string | null
}
