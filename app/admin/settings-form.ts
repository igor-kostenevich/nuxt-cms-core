import {
  CMS_SOCIAL_NETWORKS,
  type CmsSocialNetwork,
  type SiteSettingsEditState,
  type SiteSettingsSave,
  type SiteSettingsTranslation,
} from '../types/settings'
import { normalizeSocialUrl } from './social-links'

/**
 * The Settings page as a form (024): pure functions over what the person
 * typed. Whether there are unsaved changes compares normalized values — a
 * value typed back, extra spaces, a link typed without `https://`, a network
 * removed and added again with the same link, the same logo chosen again are
 * no change; so is a social row added and left empty (it is not saved either).
 * A value that cannot be saved (a link of another site) still counts as a
 * change: the person should not lose it silently.
 * The analytics switch is not part of the form (it applies at once).
 */

/** A social link row as typed. */
export interface SocialRow {
  network: CmsSocialNetwork
  url: string
}

/** Texts of one other language as typed. */
export interface TranslationRow {
  siteName: string
  address: string
}

export interface SettingsFormValues {
  siteName: string
  contactEmail: string
  contactPhone: string
  address: string
  logoMediaId: string | null
  /** In the order they were added. */
  social: SocialRow[]
  /** By language code; every language other than the default. */
  translations: Record<string, TranslationRow>
}

/** Normalized values: what would be stored. */
export interface SettingsSnapshot {
  siteName: string
  contactEmail: string | null
  contactPhone: string | null
  address: string | null
  logoMediaId: string | null
  /** Normalized link, or the trimmed text when it cannot be normalized. */
  social: Partial<Record<CmsSocialNetwork, string>>
  translations: Record<string, TranslationRow>
}

function blankToNull(value: string): string | null {
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/** Line breaks as `\n` and outer whitespace off; inner lines as typed. */
function normalizeMultiline(value: string): string {
  return value.replace(/\r\n?/g, '\n').trim()
}

/** The form for what is stored, with a row per other language (empty where it has no translation). */
export function fromEditState(state: SiteSettingsEditState, otherLocales: readonly string[]): SettingsFormValues {
  const translations: Record<string, TranslationRow> = {}

  for (const code of otherLocales) {
    const stored = state.translations.find(item => item.locale === code)
    translations[code] = { siteName: stored?.siteName ?? '', address: stored?.address ?? '' }
  }

  return {
    siteName: state.siteName,
    contactEmail: state.contactEmail ?? '',
    contactPhone: state.contactPhone ?? '',
    address: state.address ?? '',
    logoMediaId: state.logoMediaId,
    social: state.socialLinks.map(link => ({ network: link.network, url: link.url })),
    translations,
  }
}

export function toSnapshot(values: SettingsFormValues): SettingsSnapshot {
  const social: Partial<Record<CmsSocialNetwork, string>> = {}

  for (const row of values.social) {
    // A row added and left empty is nothing yet: no link, no change.
    if (row.url.trim() === '') {
      continue
    }

    const normalized = normalizeSocialUrl(row.network, row.url)
    social[row.network] = normalized.ok ? normalized.url : row.url.trim()
  }

  const translations: Record<string, TranslationRow> = {}

  for (const [code, row] of Object.entries(values.translations)) {
    translations[code] = { siteName: row.siteName.trim(), address: normalizeMultiline(row.address) }
  }

  return {
    siteName: values.siteName.trim(),
    contactEmail: blankToNull(values.contactEmail),
    contactPhone: blankToNull(values.contactPhone),
    address: blankToNull(normalizeMultiline(values.address)),
    logoMediaId: values.logoMediaId,
    social,
    translations,
  }
}

function sameTranslation(a: TranslationRow | undefined, b: TranslationRow | undefined): boolean {
  return (a?.siteName ?? '') === (b?.siteName ?? '') && (a?.address ?? '') === (b?.address ?? '')
}

/** Languages whose texts differ between two snapshots. */
export function changedLocales(current: SettingsSnapshot, loaded: SettingsSnapshot): string[] {
  const codes = new Set([...Object.keys(current.translations), ...Object.keys(loaded.translations)])
  return [...codes].filter(code => !sameTranslation(current.translations[code], loaded.translations[code])).sort()
}

export function sameSnapshot(a: SettingsSnapshot, b: SettingsSnapshot): boolean {
  return a.siteName === b.siteName
    && a.contactEmail === b.contactEmail
    && a.contactPhone === b.contactPhone
    && a.address === b.address
    && a.logoMediaId === b.logoMediaId
    && CMS_SOCIAL_NETWORKS.every(network => a.social[network] === b.social[network])
    && changedLocales(a, b).length === 0
}

export function isDirty(values: SettingsFormValues, loaded: SettingsSnapshot): boolean {
  return !sameSnapshot(toSnapshot(values), loaded)
}

/**
 * What a valid form saves: normalized values over the loaded revision, and
 * only the translations that changed (a language nobody touched is not sent,
 * so its deletion meanwhile does not stop the save). Call after validation:
 * a link that cannot be normalized is sent as typed and the database refuses it.
 */
export function toSave(values: SettingsFormValues, loaded: SettingsSnapshot, revision: number): SiteSettingsSave {
  const snapshot = toSnapshot(values)
  const translations: SiteSettingsTranslation[] = changedLocales(snapshot, loaded)
    .filter(code => snapshot.translations[code])
    .map(code => ({ locale: code, ...snapshot.translations[code]! }))

  return {
    revision,
    siteName: snapshot.siteName,
    contactEmail: snapshot.contactEmail,
    contactPhone: snapshot.contactPhone,
    address: snapshot.address,
    logoMediaId: snapshot.logoMediaId,
    socialLinks: CMS_SOCIAL_NETWORKS.flatMap(network => snapshot.social[network] ? [{ network, url: snapshot.social[network]! }] : []),
    translations,
  }
}

/** The form showing a snapshot: normalized values, social rows in the order of the networks. */
export function fromSnapshot(snapshot: SettingsSnapshot): SettingsFormValues {
  return {
    siteName: snapshot.siteName,
    contactEmail: snapshot.contactEmail ?? '',
    contactPhone: snapshot.contactPhone ?? '',
    address: snapshot.address ?? '',
    logoMediaId: snapshot.logoMediaId,
    social: CMS_SOCIAL_NETWORKS.flatMap(network => snapshot.social[network] !== undefined ? [{ network, url: snapshot.social[network]! }] : []),
    translations: Object.fromEntries(Object.entries(snapshot.translations).map(([code, row]) => [code, { ...row }])),
  }
}

// ── Saves whose answer never came (S8) ──────────────────────────────────────

/** Unconfirmed saves kept: a few attempts offline, not a history. */
export const UNCONFIRMED_LIMIT = 5

/**
 * A save whose answer never came: it may be stored already. Kept once per
 * state, the oldest dropped past the limit.
 */
export function addUnconfirmed(list: readonly SettingsSnapshot[], sent: SettingsSnapshot): SettingsSnapshot[] {
  return [...list.filter(item => !sameSnapshot(item, sent)), sent].slice(-UNCONFIRMED_LIMIT)
}

/**
 * Whether the form has changes the server may not have. While a save is
 * unconfirmed the loaded values may be outdated (that save may be stored),
 * so a form typed back to them still counts as unsaved.
 */
export function hasUnsavedChanges(
  values: SettingsFormValues,
  loaded: SettingsSnapshot,
  unconfirmed: readonly SettingsSnapshot[],
): boolean {
  return unconfirmed.length > 0 || isDirty(values, loaded)
}

/**
 * A save refused as «changed elsewhere» (CMSCH), against what is stored now:
 * - `saved` — the stored settings are what this save sends (an earlier
 *   attempt of it got in, its answer lost);
 * - `retry` — they are one of this form's unconfirmed saves: nobody else saved
 *   since, so this save may go on over them (once, over the stored revision);
 * - `stale` — somebody else saved: nothing is written over it (S7).
 */
export function afterConflict(
  stored: SettingsSnapshot,
  sent: SettingsSnapshot,
  unconfirmed: readonly SettingsSnapshot[],
): 'saved' | 'retry' | 'stale' {
  if (sameSnapshot(stored, sent)) {
    return 'saved'
  }

  return unconfirmed.some(item => sameSnapshot(stored, item)) ? 'retry' : 'stale'
}
