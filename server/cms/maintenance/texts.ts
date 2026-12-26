import type { CMS_MAINTENANCE_CORE_LOCALES, CmsMaintenanceText, CmsMaintenanceTexts } from '../../../src/config'

/**
 * The texts of the maintenance page (025): the site's own `maintenance.texts`
 * from `cms.config.ts`, else the dictionary of Core. Whole sets only, so the
 * page never mixes two languages and `lang` names the language it shows.
 */

export type MaintenanceTextSet = Required<CmsMaintenanceText>

// Exactly the languages of CMS_MAINTENANCE_CORE_LOCALES: the build warning reads that list.
export const CORE_MAINTENANCE_TEXTS: Record<(typeof CMS_MAINTENANCE_CORE_LOCALES)[number], MaintenanceTextSet> = {
  uk: {
    title: 'Сайт тимчасово недоступний',
    description: 'Ми оновлюємо сайт. Будь ласка, завітайте пізніше.',
    teamLogin: 'Вхід для команди',
  },
  en: {
    title: 'The site is temporarily unavailable',
    description: 'We\'re updating the site. Please come back later.',
    teamLogin: 'Team sign-in',
  },
}

/** The site's texts over those of Core for one language; null when a text is still missing. */
export function textSetFor(locale: string, site: CmsMaintenanceTexts): MaintenanceTextSet | null {
  const core = (CORE_MAINTENANCE_TEXTS as Record<string, MaintenanceTextSet | undefined>)[locale]
  const own = site[locale]
  const title = own?.title ?? core?.title
  const description = own?.description ?? core?.description
  const teamLogin = own?.teamLogin ?? core?.teamLogin

  return title && description && teamLogin ? { title, description, teamLogin } : null
}

export interface ResolvedMaintenanceTexts {
  /** The language of the texts: the page's `lang` and `dir`. */
  locale: string
  texts: MaintenanceTextSet
  /** Neither the language asked for nor the default one had texts: English of Core. */
  fellBack: boolean
}

/** `en` of `en-GB`: texts of the language serve its regional variants. */
function baseLanguage(locale: string): string {
  return locale.split('-', 1)[0] ?? locale
}

/**
 * The language asked for (or its base language), then the default language of the site, then
 * English of Core.
 */
export function resolveMaintenanceTexts(
  locale: string,
  defaultLocale: string,
  site: CmsMaintenanceTexts,
): ResolvedMaintenanceTexts {
  const candidates = [...new Set([locale, baseLanguage(locale), defaultLocale, baseLanguage(defaultLocale)])]

  for (const candidate of candidates) {
    const texts = textSetFor(candidate, site)

    if (texts) {
      return { locale: candidate, texts, fellBack: false }
    }
  }

  return { locale: 'en', texts: CORE_MAINTENANCE_TEXTS.en, fellBack: true }
}
