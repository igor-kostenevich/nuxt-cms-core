import type { CmsSocialNetwork, SiteSettingsSave } from '../types/settings'
import type { Database, Json } from './database.types'

/** The arguments as the generated types spell them (no nulls). */
export type SaveArgs = Database['public']['Functions']['cms_site_settings_save']['Args']

/**
 * Arguments of `cms_site_settings_save` (024). The generated types cannot say
 * that an argument may be null; null clears a value. snake_case stays inside
 * app/data.
 */
export type SiteSettingsSaveArgs = { [K in keyof SaveArgs]: K extends 'expected_revision' | 'new_site_name' | 'new_translations' ? SaveArgs[K] : SaveArgs[K] | null }

/** The column of each network. */
export const SOCIAL_COLUMNS = {
  instagram: 'instagram_url',
  facebook: 'facebook_url',
  youtube: 'youtube_url',
  tiktok: 'tiktok_url',
  telegram: 'telegram_url',
} as const satisfies Record<CmsSocialNetwork, string>

/**
 * Maps a save of the Settings page onto the function's arguments. Values are
 * already normalized by the form; the database checks them as sent.
 */
export function toSaveArgs(next: SiteSettingsSave): SiteSettingsSaveArgs {
  const link = (network: CmsSocialNetwork) => next.socialLinks.find(item => item.network === network)?.url ?? null

  return {
    expected_revision: next.revision,
    new_site_name: next.siteName,
    new_contact_email: next.contactEmail,
    new_contact_phone: next.contactPhone,
    new_address: next.address,
    new_logo_media_id: next.logoMediaId,
    new_instagram_url: link('instagram'),
    new_facebook_url: link('facebook'),
    new_youtube_url: link('youtube'),
    new_tiktok_url: link('tiktok'),
    new_telegram_url: link('telegram'),
    new_translations: next.translations.map(item => ({
      locale: item.locale,
      site_name: item.siteName,
      address: item.address,
    })) satisfies Json,
  }
}

/** The owner's analytics switch (013): written alone, guarded by the database. */
export interface SiteAnalyticsWrite {
  analytics_enabled: boolean
}

/** Visitor access of the site (025): written alone, outside the Settings form and its revision. */
export interface SiteMaintenanceWrite {
  maintenance_mode: boolean
}
