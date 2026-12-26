import { CMS_LOCALE_PATTERN } from '../../../src/config'

/**
 * The language of the maintenance page (025): the site's hook, else the first
 * segment of the address — each only when it is an active language of the
 * site — else the default language of the site, else the bootstrap locale of
 * `cms.config.ts` while the site has no languages yet.
 */

/** The first segment of the path when it looks like a language code (`/uk/about` → `uk`). */
export function localeCandidate(path: string): string | null {
  const segment = path.split(/[?#]/, 1)[0]?.split('/').find(part => part !== '') ?? ''
  return CMS_LOCALE_PATTERN.test(segment) ? segment : null
}

export interface MaintenanceLanguages {
  /** Active languages of the site; empty while it has none. */
  active: string[]
  /** The default language of the site, or null while it has none. */
  defaultLocale: string | null
}

export function chooseMaintenanceLocale(
  candidates: (string | null | undefined)[],
  languages: MaintenanceLanguages,
  bootstrapLocale: string,
): string {
  const chosen = candidates.find(candidate => candidate && languages.active.includes(candidate))
  return chosen ?? languages.defaultLocale ?? bootstrapLocale
}

/** Language subtags written right to left, for runtimes without `Intl.Locale` text info. */
const RTL_LANGUAGES = new Set(['ar', 'arc', 'ckb', 'dv', 'fa', 'he', 'iw', 'ks', 'ps', 'sd', 'ug', 'ur', 'yi'])
const RTL_SCRIPTS = new Set(['Arab', 'Hebr', 'Syrc', 'Thaa', 'Nkoo', 'Adlm', 'Rohg'])

/** `rtl` for languages written right to left, by the code alone (no database column). */
export function textDirection(locale: string): 'ltr' | 'rtl' {
  try {
    const parsed = new Intl.Locale(locale) as Intl.Locale & {
      getTextInfo?: () => { direction?: string }
      textInfo?: { direction?: string }
    }
    const direction = parsed.getTextInfo?.().direction ?? parsed.textInfo?.direction

    if (direction === 'rtl' || direction === 'ltr') {
      return direction
    }

    if (parsed.script) {
      return RTL_SCRIPTS.has(parsed.script) ? 'rtl' : 'ltr'
    }

    return RTL_LANGUAGES.has(parsed.language) ? 'rtl' : 'ltr'
  } catch {
    return 'ltr'
  }
}
