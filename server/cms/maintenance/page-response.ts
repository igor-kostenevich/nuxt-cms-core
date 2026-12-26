import { cmsConfig } from '#cms/config'
import { cmsMaintenanceTexts } from '#cms/maintenance'
import type { H3Event } from 'h3'
import { createLanguagesRepository } from '../../../app/data/repositories/languages.repository'
import { createSettingsRepository } from '../../../app/data/repositories/settings.repository'
import type { CmsMaintenanceLocaleContext, CmsMaintenanceRenderContext } from '../../../app/types/maintenance'
import type { SiteSettings } from '../../../app/types/settings'
import { chooseMaintenanceLocale, localeCandidate, textDirection, type MaintenanceLanguages } from './locale'
import { renderMaintenancePage } from './page'
import { resolveMaintenanceTexts } from './texts'

/**
 * Builds the maintenance page of one request (025): the language, the texts,
 * the saved settings, the site's hooks. Never rejects: whatever cannot be read
 * leaves a plainer page, never an error page of the site.
 */

interface PageData {
  languages: MaintenanceLanguages
  settings: SiteSettings | null
}

/** The name of the site from the last successful read: the page keeps it when the settings fail. */
let knownSiteName: string | null = null
const warnedLocales = new Set<string>()

/** Visitors' pages share the data for a few seconds: a crawler on a closed site costs no query per hit. */
const DATA_TTL_MS = 10_000
const MAX_CACHED = 20
const cache = new Map<string, { at: number, data: Promise<PageData> }>()

async function readLanguages(): Promise<MaintenanceLanguages | null> {
  try {
    const languages = await createLanguagesRepository().listActive()
    return {
      active: languages.map(language => language.code),
      defaultLocale: languages.find(language => language.isDefault)?.code ?? null,
    }
  } catch {
    return null
  }
}

async function readSettings(locale: string | null): Promise<SiteSettings | null> {
  try {
    const settings = await createSettingsRepository().get(locale)
    knownSiteName = settings.siteName
    return settings
  } catch {
    return null
  }
}

/**
 * One round of queries when the guessed language is the one shown (or none
 * was guessed): the default language has no translation row, so the record
 * as it is serves it.
 */
async function loadData(guess: string | null, candidates: (string | null)[]): Promise<PageData & { locale: string }> {
  const [languages, guessed] = await Promise.all([readLanguages(), readSettings(guess)])
  const known = languages ?? { active: [], defaultLocale: null }
  const locale = chooseMaintenanceLocale(candidates, known, cmsConfig.defaultLocale)
  const shownWithGuess = guess === locale || (guess === null && locale === known.defaultLocale)
  const settings = shownWithGuess || !languages ? guessed : await readSettings(locale === known.defaultLocale ? null : locale)

  return { languages: known, settings, locale }
}

function cachedData(guess: string | null, candidates: (string | null)[]): Promise<PageData & { locale: string }> {
  const key = JSON.stringify(candidates)
  const now = Date.now()
  const hit = cache.get(key)

  if (hit && now - hit.at < DATA_TTL_MS) {
    return hit.data as Promise<PageData & { locale: string }>
  }

  const data = loadData(guess, candidates)

  if (cache.size >= MAX_CACHED) {
    cache.clear()
  }

  cache.set(key, { at: now, data })
  return data
}

export interface MaintenancePageRequest {
  event: H3Event
  path: string
  /** The preview of a CMS member: fresh saved data, `?locale=` instead of the hook. */
  preview?: { locale: string | null }
}

export async function buildMaintenancePage({ event, path, preview }: MaintenancePageRequest): Promise<string> {
  const hooks = useNitroApp().hooks
  let candidates: (string | null)[]

  if (preview) {
    candidates = [preview.locale]
  } else {
    const context: CmsMaintenanceLocaleContext = { event, path, locale: null }

    try {
      await hooks.callHook('cms:maintenance:locale', context)
    } catch (cause) {
      console.error('[nuxt-cms-core] maintenance: the cms:maintenance:locale hook failed:', cause instanceof Error ? cause.message : 'unknown error')
    }

    candidates = [typeof context.locale === 'string' ? context.locale : null, localeCandidate(path)]
  }

  const guess = candidates.find(candidate => candidate !== null) ?? null
  const { languages, settings, locale } = preview ? await loadData(guess, candidates) : await cachedData(guess, candidates)
  const resolved = resolveMaintenanceTexts(locale, languages.defaultLocale ?? cmsConfig.defaultLocale, cmsMaintenanceTexts)

  if (resolved.fellBack && !warnedLocales.has(locale)) {
    warnedLocales.add(locale)
    console.warn(`[nuxt-cms-core] maintenance: no texts for "${locale}" or the default language; the page is in English. Add them to maintenance.texts in cms.config.ts.`)
  }

  const dir = textDirection(resolved.locale)
  const render: CmsMaintenanceRenderContext = {
    event,
    locale: resolved.locale,
    dir,
    texts: Object.freeze({ ...resolved.texts }),
    settings: settings ? Object.freeze({ ...settings }) : null,
    preview: preview !== undefined,
    html: null,
  }

  try {
    await hooks.callHook('cms:maintenance:render', render)
  } catch (cause) {
    console.error('[nuxt-cms-core] maintenance: the cms:maintenance:render hook failed; the page of Core is shown:', cause instanceof Error ? cause.message : 'unknown error')
    render.html = null
  }

  if (typeof render.html === 'string' && render.html !== '') {
    return render.html
  }

  return renderMaintenancePage({
    locale: resolved.locale,
    dir,
    texts: resolved.texts,
    siteName: settings?.siteName ?? knownSiteName,
    logoUrl: settings?.logo?.url ?? null,
    phone: settings?.contactPhone ?? null,
    email: settings?.contactEmail ?? null,
    socialLinks: settings?.socialLinks ?? [],
  })
}
