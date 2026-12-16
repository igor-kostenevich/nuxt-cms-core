import type { CmsMedia } from './media'

/**
 * Global site settings a CMS admin can change without a deployment.
 *
 * This is the application-level shape. It intentionally does not mirror the
 * database row, so the table can be reshaped or moved to another backend
 * without touching consumers.
 */
export interface SiteSettings {
  siteName: string
  contactEmail: string | null
  contactPhone: string | null
  maintenanceMode: boolean
  /**
   * The owner's switch for collecting visit statistics on the site (013).
   * Only the owner may change it (`analytics.manage`); it does not mean
   * analytics is set up — that is the developer's env.
   */
  analyticsEnabled: boolean
  /** Settings → Brand (009). Null when not set or its media was deleted. */
  logo: CmsMedia | null
  favicon: CmsMedia | null
}

/**
 * What Settings → General writes. Not the maintenance flag: it has no effect on
 * the site until epic 025, so the admin does not offer it (015, C-132).
 */
export type SiteSettingsForm = Omit<SiteSettings, 'logo' | 'favicon' | 'analyticsEnabled' | 'maintenanceMode'>

/**
 * What Settings → Brand writes: only the slots that changed, a media id or
 * null to clear. A slot left out keeps its stored value, so changing the logo
 * never overwrites a favicon someone else just set.
 */
export interface SiteBrandForm {
  logoMediaId?: string | null
  faviconMediaId?: string | null
}

/**
 * Texts of the site settings in a language other than the default (C-82).
 * Contacts are shared by all languages. An empty value shows the default.
 */
export interface SiteSettingsTranslation {
  locale: string
  siteName: string
}
