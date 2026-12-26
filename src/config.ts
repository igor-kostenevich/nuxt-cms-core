/**
 * Public shape of `cms.config.ts` in a client project.
 * Every field is optional: a project without `cms.config.ts` must still work.
 */
export interface CmsConfig {
  debug?: boolean
  /**
   * Bootstrap locale, e.g. `uk` or `en-GB`: the locale the site reads content
   * in while no language exists in Settings → Languages. Once a language is
   * added, the default language of the database decides (C-83).
   */
  defaultLocale?: string
  /** Edit Mode settings. */
  editor?: {
    /**
     * How many steps Undo keeps in one editing session (MASTER_PLAN C-12).
     * Undo is local to the editor tab; published versions are Revisions.
     * Whole number from 1 to 500.
     */
    historyLimit?: number
  }
  /** Access to the CMS (015, MASTER_PLAN C-134). */
  auth?: {
    /**
     * `false` (default): the Supabase Auth of this project serves only the CMS.
     * Accepting an invitation creates the person's account, its email marked
     * confirmed by the owner's invitation.
     * `true`: visitors of the site have their own accounts in the same Auth
     * (sign-up, a customer area). The CMS then creates no accounts: the person
     * signs up on the site under its rules first and accepts the invitation with
     * that account, so the site's email confirmation policy is never bypassed.
     */
    siteAccounts?: boolean
  }
  /** Analytics (013). The provider itself is configured with env variables. */
  analytics?: {
    /**
     * `required` (default): the tracking tag waits for the visitor's consent,
     * given by the site's cookie banner through `useCmsAnalytics().setConsent()`.
     * `not-required`: tracking starts without waiting. An explicit
     * `setConsent('denied')` stops it in both modes.
     */
    consent?: CmsAnalyticsConsentMode
    /**
     * IANA time zone of the site, e.g. `Europe/Kyiv`. Days of the reports and
     * of form submissions are counted in it. Must match the time zone of the
     * GA4 property. Default `UTC`.
     */
    timeZone?: string
    /**
     * Path prefixes that are never tracked, e.g. `['/account', '/checkout']`.
     * A prefix matches whole path segments (`/account` covers `/account/orders`,
     * not `/accounts`), with or without a leading language segment (`/uk/account`).
     * `/admin` is always excluded.
     */
    exclude?: string[]
  }
  /**
   * The page visitors see while the site is closed (025). Server-only: these
   * values never reach the browser bundle.
   */
  maintenance?: {
    /**
     * Texts per language code, e.g. `{ de: { title, description, teamLogin } }`.
     * Core has Ukrainian and English; a text left out comes from Core when Core
     * has the language. A language without a full set shows the default
     * language of the site, then English.
     */
    texts?: CmsMaintenanceTexts
  }
}

/** Texts of the maintenance page in one language. Limits: 120 / 500 / 60 characters. */
export interface CmsMaintenanceText {
  title?: string
  description?: string
  teamLogin?: string
}

export type CmsMaintenanceTexts = Record<string, CmsMaintenanceText>

/** Languages whose maintenance texts Core ships (server/cms/maintenance/texts.ts holds them). */
export const CMS_MAINTENANCE_CORE_LOCALES = ['uk', 'en'] as const

export const CMS_MAINTENANCE_TEXT_LIMITS: Record<keyof CmsMaintenanceText, number> = {
  title: 120,
  description: 500,
  teamLogin: 60,
}

export type CmsAnalyticsConsentMode = 'required' | 'not-required'

/**
 * Config after merging with defaults. This is what CMS Core code works with.
 */
export interface ResolvedCmsConfig {
  debug: boolean
  defaultLocale: string
  editor: {
    historyLimit: number
  }
  auth: {
    siteAccounts: boolean
  }
  analytics: {
    consent: CmsAnalyticsConsentMode
    timeZone: string
    exclude: string[]
  }
}

/**
 * Canonical BCP 47 subset: language, optional script, optional region
 * (`uk`, `en-GB`, `zh-Hant`, `es-419`). One spelling per language, so `en-gb`
 * is rejected. Keep identical to the `cms_locale` domain in SQL (migration cms_pages).
 */
export const CMS_LOCALE_PATTERN = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|\d{3}))?$/

/**
 * Value checks beyond the type. A rejected value falls back to its default
 * with a build-time warning instead of silently matching no content.
 */
const formatChecks: Record<string, (value: unknown) => boolean> = {
  'defaultLocale': value => CMS_LOCALE_PATTERN.test(value as string),
  'editor.historyLimit': value => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 500,
  'analytics.consent': value => value === 'required' || value === 'not-required',
  'analytics.timeZone': value => isTimeZone(value as string),
  'analytics.exclude': value => Array.isArray(value)
    && value.every(item => typeof item === 'string' && /^\/[^?#\s]*$/.test(item) && item !== '/'),
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
    return true
  }
  catch {
    return false
  }
}

export const defaultCmsConfig: ResolvedCmsConfig = {
  debug: false,
  defaultLocale: 'en',
  editor: {
    historyLimit: 100,
  },
  auth: {
    siteAccounts: false,
  },
  analytics: {
    consent: 'required',
    timeZone: 'UTC',
    exclude: [],
  },
}

/**
 * Infrastructure values that come from the environment, not from `cms.config.ts`.
 * Exposed through `runtimeConfig.public.cms` so a deployed build can be pointed
 * at another backend without rebuilding.
 */
export interface CmsRuntimeConfig {
  supabaseUrl: string
  supabaseKey: string
  /** GA4 measurement ID (`G-…`), NUXT_PUBLIC_CMS_ANALYTICS_MEASUREMENT_ID. Empty: no tracking. */
  analyticsMeasurementId: string
  /**
   * «Forgot password?» by email (023, C-138), NUXT_PUBLIC_CMS_PASSWORD_RECOVERY.
   * Only `true` turns it on, once the project's Auth has its own SMTP and the
   * `/admin/recovery` redirect URL. A property of the environment, not of the site.
   */
  passwordRecovery: boolean | string
}

export function defineCmsConfig(config: CmsConfig): CmsConfig {
  return config
}

export interface CmsConfigResolution {
  config: ResolvedCmsConfig
  /** Keys left out of the result, with the reason, for a build-time warning. */
  ignored: { key: string, reason: 'unknown' | 'type' | 'format' }[]
  /** Server-only values (025): kept out of `config`, which ships to the browser. */
  server: { maintenanceTexts: CmsMaintenanceTexts }
}

/**
 * Merges `cms.config.ts` with defaults.
 *
 * The result is embedded in `#cms/config` and ships in the client bundle, and
 * c12 loads the file without typechecking it. So only keys Core knows are
 * kept, and only when the value has the default's type: a stray private value
 * stays out of the bundle, and a function does not silently vanish in
 * JSON.stringify. Groups such as `editor` are plain objects and merge key by
 * key; `formatChecks` covers values whose shape matters (dotted keys).
 */
export function resolveCmsConfig(config?: CmsConfig): CmsConfigResolution {
  const ignored: CmsConfigResolution['ignored'] = []
  const { maintenance, ...shipped } = isPlainObject(config) ? config : {} as CmsConfig
  const resolved = mergeLevel(defaultCmsConfig, shipped, '', ignored) as unknown as ResolvedCmsConfig
  const maintenanceTexts = resolveMaintenanceTexts(maintenance, ignored)

  return { config: resolved, ignored, server: { maintenanceTexts } }
}

/**
 * `maintenance.texts` (025): language codes of the `cms_locale` format, known
 * text keys, non-empty strings within the limits. Anything else is left out
 * with a warning; the rest of a language stays.
 */
function resolveMaintenanceTexts(input: unknown, ignored: CmsConfigResolution['ignored']): CmsMaintenanceTexts {
  const result: CmsMaintenanceTexts = {}

  if (input === undefined) {
    return result
  }

  if (!isPlainObject(input)) {
    ignored.push({ key: 'maintenance', reason: 'type' })
    return result
  }

  for (const [key, value] of Object.entries(input)) {
    if (key !== 'texts') {
      ignored.push({ key: `maintenance.${key}`, reason: 'unknown' })
      continue
    }

    if (value === undefined) {
      continue
    }

    if (!isPlainObject(value)) {
      ignored.push({ key: 'maintenance.texts', reason: 'type' })
      continue
    }

    for (const [locale, texts] of Object.entries(value)) {
      const path = `maintenance.texts.${locale}`

      if (!CMS_LOCALE_PATTERN.test(locale)) {
        ignored.push({ key: path, reason: 'format' })
        continue
      }

      if (!isPlainObject(texts)) {
        ignored.push({ key: path, reason: 'type' })
        continue
      }

      const set: CmsMaintenanceText = {}

      for (const [name, text] of Object.entries(texts)) {
        if (!Object.hasOwn(CMS_MAINTENANCE_TEXT_LIMITS, name)) {
          ignored.push({ key: `${path}.${name}`, reason: 'unknown' })
          continue
        }

        const trimmed = typeof text === 'string' ? text.trim() : ''
        const limit = CMS_MAINTENANCE_TEXT_LIMITS[name as keyof CmsMaintenanceText]

        if (typeof text !== 'string') {
          ignored.push({ key: `${path}.${name}`, reason: 'type' })
        } else if (trimmed === '' || trimmed.length > limit) {
          ignored.push({ key: `${path}.${name}`, reason: 'format' })
        } else {
          set[name as keyof CmsMaintenanceText] = trimmed
        }
      }

      if (Object.keys(set).length > 0) {
        result[locale] = set
      }
    }
  }

  return result
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function mergeLevel(
  defaults: object,
  input: unknown,
  prefix: string,
  ignored: CmsConfigResolution['ignored'],
): Record<string, unknown> {
  const base = defaults as Record<string, unknown>
  const target: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(base)) {
    target[key] = isPlainObject(value) ? mergeLevel(value, undefined, `${prefix}${key}.`, ignored) : value
  }

  if (!isPlainObject(input)) {
    return target
  }

  for (const [key, value] of Object.entries(input)) {
    const path = `${prefix}${key}`

    if (!Object.hasOwn(base, key)) {
      ignored.push({ key: path, reason: 'unknown' })
      continue
    }

    if (value === undefined) {
      continue
    }

    const fallback = base[key]

    if (isPlainObject(fallback)) {
      if (!isPlainObject(value)) {
        ignored.push({ key: path, reason: 'type' })
        continue
      }

      target[key] = mergeLevel(fallback, value, `${path}.`, ignored)
      continue
    }

    if (typeof value !== typeof fallback) {
      ignored.push({ key: path, reason: 'type' })
      continue
    }

    if (formatChecks[path]?.(value) === false) {
      ignored.push({ key: path, reason: 'format' })
      continue
    }

    target[key] = value
  }

  return target
}

// Site texts (C-85) are declared next to the config, in cms.texts.ts.
export { defineCmsTexts, type CmsTextDefinition, type CmsTextsInput } from './texts'
export type { CmsSchemaSpec, CmsSchemaField } from './schema'
// Forms (011) are declared next to the config, in cms.forms.ts.
export {
  defineCmsForms,
  type CmsFormDefinition,
  type CmsFormFieldDefinition,
  type CmsFormFieldRole,
  type CmsFormFieldType,
  type CmsFormsInput,
} from './forms'
// Content (014) is declared next to the config, in cms.content.ts.
export {
  defineCmsContent,
  type CmsContentInput,
  type CmsContentLabel,
  type CmsContentOrder,
  type CmsContentPage,
  type CmsContentPageInput,
  type CmsContentType,
  type CmsContentTypeInput,
  type ResolvedCmsContent,
} from './content'
export type {
  CmsContentBooleanField,
  CmsContentDateField,
  CmsContentDateRangeField,
  CmsContentDateRangeValue,
  CmsContentDateTimeField,
  CmsContentEmailField,
  CmsContentField,
  CmsContentFieldType,
  CmsContentFieldWidth,
  CmsContentImageField,
  CmsContentLinkField,
  CmsContentMultiselectField,
  CmsContentNumberField,
  CmsContentPhoneField,
  CmsContentRadioField,
  CmsContentRichTextField,
  CmsContentSelectField,
  CmsContentSelectOption,
  CmsContentTextareaField,
  CmsContentTextField,
  CmsContentUrlField,
} from './content-fields'
