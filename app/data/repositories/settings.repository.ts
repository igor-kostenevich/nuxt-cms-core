import type { H3Event } from 'h3'
import { toSafeHref } from '../../primitives/link'
import {
  CMS_SOCIAL_NETWORKS,
  type CmsSocialLink,
  type SiteSettings,
  type SiteSettingsEditState,
  type SiteSettingsSave,
} from '../../types/settings'
import { CmsDataError } from '../errors'
import { MEDIA_COLUMNS, toCmsMedia, type MediaRow } from '../media-row'
import { SOCIAL_COLUMNS, toSaveArgs, type SaveArgs, type SiteAnalyticsWrite, type SiteMaintenanceWrite } from '../settings-write'
import { createSupabaseStorage } from '../storage/supabase-storage'
import { getSupabaseClient, toCmsDataError } from '../supabase'

const TABLE = 'cms_site_settings'
// Texts per language other than the default (D-30 → C-82): the name and the address (024).
const TRANSLATIONS_TABLE = 'cms_site_settings_translations'
const SOCIAL_SELECT = CMS_SOCIAL_NETWORKS.map(network => SOCIAL_COLUMNS[network]).join(', ')
// Brand media come embedded through the foreign keys: one request. RLS on
// cms_media hides a deleted item, so it reads as null.
const COLUMNS = `site_name, contact_email, contact_phone, address, ${SOCIAL_SELECT}, maintenance_mode, analytics_enabled, `
  + `logo:cms_media!cms_site_settings_logo_media_fkey(${MEDIA_COLUMNS}), `
  + `favicon:cms_media!cms_site_settings_favicon_media_fkey(${MEDIA_COLUMNS})`
/** What the Settings page reads (024): the stored logo id too, and the revision. */
const EDIT_COLUMNS = `revision, site_name, contact_email, contact_phone, address, ${SOCIAL_SELECT}, analytics_enabled, logo_media_id, `
  + `logo:cms_media!cms_site_settings_logo_media_fkey(${MEDIA_COLUMNS})`
/** The only row: `cms_site_settings_single_row` enforces `id = 1`. */
const ROW_ID = 1

type SocialColumns = { [K in typeof SOCIAL_COLUMNS[CmsSocialLink['network']]]: string | null }

/** Database row shape. snake_case stays inside the data layer. */
interface SiteSettingsRow extends SocialColumns {
  site_name: string
  contact_email: string | null
  contact_phone: string | null
  address: string | null
  maintenance_mode: boolean
  analytics_enabled: boolean
  logo?: MediaRow | null
  favicon?: MediaRow | null
}

interface EditRow extends SocialColumns {
  revision: number
  site_name: string
  contact_email: string | null
  contact_phone: string | null
  address: string | null
  analytics_enabled: boolean
  logo_media_id: string | null
  logo?: MediaRow | null
}

/** The set links, in the fixed order of the networks. */
function toSocialLinks(row: SocialColumns): CmsSocialLink[] {
  return CMS_SOCIAL_NETWORKS.flatMap((network) => {
    const url = row[SOCIAL_COLUMNS[network]]
    return url ? [{ network, url }] : []
  })
}

/**
 * Links the site renders (024): the database already accepts only `https://`
 * pages of the networks; as stored values they still pass the href allow-list
 * of `app/primitives/link.ts` (C-49), so a Client may render `link.url` as it is.
 */
function isSafeSocialLink(link: CmsSocialLink): boolean {
  return toSafeHref(link.url)?.startsWith('https://') === true
}

export function createSettingsRepository(request?: H3Event) {
  const storage = createSupabaseStorage(request)

  function toSiteSettings(row: SiteSettingsRow): SiteSettings {
    return {
      siteName: row.site_name,
      contactEmail: row.contact_email,
      contactPhone: row.contact_phone,
      address: row.address,
      socialLinks: toSocialLinks(row).filter(isSafeSocialLink),
      maintenanceMode: row.maintenance_mode,
      analyticsEnabled: row.analytics_enabled,
      logo: row.logo ? toCmsMedia(row.logo, storage) : null,
      favicon: row.favicon ? toCmsMedia(row.favicon, storage) : null,
    }
  }

  /**
   * Reads the single settings record. With a locale, its texts (the name and
   * the address) replace those of the default locale where they are set; the
   * default locale has no translation row, so it reads the record as is.
   * Throws CmsDataError if the record is missing.
   */
  async function get(locale?: string | null): Promise<SiteSettings> {
    const client = getSupabaseClient()
    const [settings, translation] = await Promise.all([
      client.from(TABLE).select(COLUMNS).single<SiteSettingsRow>(),
      locale
        ? client.from(TRANSLATIONS_TABLE).select('site_name, address').eq('locale', locale).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ])

    if (settings.error) {
      throw toCmsDataError(settings.error, 'Failed to load site settings')
    }

    if (translation.error) {
      throw toCmsDataError(translation.error, 'Failed to load site settings')
    }

    const result = toSiteSettings(settings.data)
    const siteName = translation.data?.site_name?.trim()
    const address = translation.data?.address?.trim()

    return {
      ...result,
      ...(siteName ? { siteName } : {}),
      ...(address ? { address } : {}),
    }
  }

  /**
   * What the Settings page edits (024), with the session: hidden languages are
   * read by CMS users only. The record first, then the translations: a
   * translation saved in between moves the revision on, so the page saves
   * over a revision no newer than what it shows and is refused, never
   * writing over the newer translation.
   */
  async function getForEdit(): Promise<SiteSettingsEditState> {
    const { getSupabaseAuthClient } = await import('../supabase-auth')
    const client = getSupabaseAuthClient(request)
    const settings = await client.from(TABLE).select(EDIT_COLUMNS).single<EditRow>()

    if (settings.error) {
      throw toCmsDataError(settings.error, 'Failed to load site settings')
    }

    const translations = await client.from(TRANSLATIONS_TABLE).select('locale, site_name, address')

    if (translations.error) {
      throw toCmsDataError(translations.error, 'Failed to load site settings')
    }

    const row = settings.data

    return {
      revision: row.revision,
      siteName: row.site_name,
      contactEmail: row.contact_email,
      contactPhone: row.contact_phone,
      address: row.address,
      logoMediaId: row.logo_media_id,
      logo: row.logo ? toCmsMedia(row.logo, storage) : null,
      socialLinks: toSocialLinks(row),
      translations: translations.data.map(item => ({ locale: item.locale, siteName: item.site_name, address: item.address })),
      analyticsEnabled: row.analytics_enabled,
    }
  }

  /**
   * Saves the Settings page in one transaction over the revision it loaded;
   * returns the new revision. Refusals: `changed` (saved elsewhere meanwhile,
   * or a language of a translation is gone), `not_found` (a newly chosen logo
   * is unavailable), `validation`, `permission_denied`.
   */
  async function save(next: SiteSettingsSave): Promise<number> {
    const { getSupabaseAuthClient } = await import('../supabase-auth')
    const { data, error } = await getSupabaseAuthClient(request)
      // Null arguments clear values; the generated types cannot say so.
      .rpc('cms_site_settings_save', toSaveArgs(next) as SaveArgs)

    if (error) {
      // Malformed input (a revision, the translations, an empty name): the
      // form's values, not the connection.
      if (error.code === '22023') {
        throw new CmsDataError('validation', `Failed to save site settings: ${error.message}`, { cause: error })
      }

      throw toCmsDataError(error, 'Failed to save site settings')
    }

    if (typeof data !== 'number') {
      throw new CmsDataError('unknown', 'Failed to save site settings: no revision returned.')
    }

    return data
  }

  /** The owner's analytics switch (013). The database refuses it to anyone but the owner. */
  async function setAnalyticsEnabled(enabled: boolean): Promise<SiteSettings> {
    const { getSupabaseAuthClient } = await import('../supabase-auth')
    const values: SiteAnalyticsWrite = { analytics_enabled: enabled }
    const { data, error } = await getSupabaseAuthClient(request)
      .from(TABLE)
      .update(values)
      .eq('id', ROW_ID)
      .select(COLUMNS)
      .single<SiteSettingsRow>()

    if (error) {
      // The row exists. Zero rows here means the policy rejected the write.
      if (error.code === 'PGRST116') {
        throw new CmsDataError('permission_denied', 'Failed to update site settings.')
      }

      throw toCmsDataError(error, 'Failed to update site settings')
    }

    return toSiteSettings(data)
  }

  /**
   * Whether the site is closed for visitors (025), read anonymously: the
   * maintenance gate of the server. Throws CmsDataError when it cannot be read
   * (the gate then decides, see server/cms/maintenance/flag.ts).
   */
  async function getMaintenanceMode(signal?: AbortSignal): Promise<boolean> {
    let query = getSupabaseClient().from(TABLE).select('maintenance_mode').eq('id', ROW_ID)

    if (signal) {
      query = query.abortSignal(signal)
    }

    const { data, error } = await query.single<{ maintenance_mode: boolean }>()

    if (error) {
      throw toCmsDataError(error, 'Failed to read the maintenance flag')
    }

    return data.maintenance_mode === true
  }

  /**
   * Closes or opens the site for visitors (025): sets the value, not a toggle,
   * so a repeated confirmation writes the same value and logs no new event.
   * Owner and admin (`settings.update`); returns the stored value.
   */
  async function setMaintenanceMode(enabled: boolean): Promise<boolean> {
    const { getSupabaseAuthClient } = await import('../supabase-auth')
    const values: SiteMaintenanceWrite = { maintenance_mode: enabled }
    const { data, error } = await getSupabaseAuthClient(request)
      .from(TABLE)
      .update(values)
      .eq('id', ROW_ID)
      .select('maintenance_mode')
      .single<{ maintenance_mode: boolean }>()

    if (error) {
      // The row exists and client roles cannot delete it: zero rows means the policy refused.
      if (error.code === 'PGRST116') {
        throw new CmsDataError('permission_denied', 'Failed to change the visitor access of the site.')
      }

      throw toCmsDataError(error, 'Failed to change the visitor access of the site')
    }

    return data.maintenance_mode === true
  }

  return { get, getForEdit, save, setAnalyticsEnabled, getMaintenanceMode, setMaintenanceMode }
}
