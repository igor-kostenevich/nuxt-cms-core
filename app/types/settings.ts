import type { CmsMedia } from './media'

/**
 * Global site settings a CMS admin can change without a deployment.
 *
 * This is the application-level shape. It intentionally does not mirror the
 * database row, so the table can be reshaped or moved to another backend
 * without touching consumers.
 */
/**
 * The social networks a site may link to (024, C-139): a closed list, one
 * address per network, an https URL on the network's own domain. A new
 * network is a change of Core (a column and its check), not a setting.
 */
export const CMS_SOCIAL_NETWORKS = ['instagram', 'facebook', 'youtube', 'tiktok', 'telegram'] as const

export type CmsSocialNetwork = (typeof CMS_SOCIAL_NETWORKS)[number]

/** A social link of the site. `url` is an https URL on the network's own domain: the database refuses anything else. */
export interface CmsSocialLink {
  network: CmsSocialNetwork
  url: string
}

export interface SiteSettings {
  siteName: string
  contactEmail: string | null
  contactPhone: string | null
  /**
   * The postal address as one multi-line text (024), in the current language
   * where it is translated. Plain text: render it as text (line breaks with
   * `white-space: pre-line`), never as HTML.
   */
  address: string | null
  /** The set social links (024), always in the order of `CMS_SOCIAL_NETWORKS`. */
  socialLinks: CmsSocialLink[]
  maintenanceMode: boolean
  /**
   * The owner's switch for collecting visit statistics on the site (013).
   * Only the owner may change it (`analytics.manage`); it does not mean
   * analytics is set up — that is the developer's env.
   */
  analyticsEnabled: boolean
  /** Settings → Logo (009, 024). Null when not set or its media was deleted. */
  logo: CmsMedia | null
  /**
   * Stored favicon (009). Not edited in the admin since 024: the favicon is
   * the Client Project's code. Kept for compatibility.
   */
  favicon: CmsMedia | null
}

/**
 * Texts of the site settings in a language other than the default (C-82):
 * the name and the address. Contacts are shared by all languages. An empty
 * value shows the default.
 */
export interface SiteSettingsTranslation {
  locale: string
  siteName: string
  address: string
}

/**
 * What the Settings page edits (024), read with the session: the values as
 * stored, the translations of every language other than the default (hidden
 * ones too) and the revision the save is made over. Admin only.
 */
export interface SiteSettingsEditState {
  revision: number
  siteName: string
  contactEmail: string | null
  contactPhone: string | null
  address: string | null
  /** The stored logo id, also when its file was deleted (then `logo` is null). */
  logoMediaId: string | null
  logo: CmsMedia | null
  socialLinks: CmsSocialLink[]
  translations: SiteSettingsTranslation[]
  analyticsEnabled: boolean
}

/** What the Settings page saves in one go (024): values already normalized, over the revision it loaded. */
export interface SiteSettingsSave {
  revision: number
  siteName: string
  contactEmail: string | null
  contactPhone: string | null
  address: string | null
  logoMediaId: string | null
  socialLinks: CmsSocialLink[]
  /** Only the languages to write; a language left out keeps its stored texts. */
  translations: SiteSettingsTranslation[]
}
