import type { CmsItemPreview, CmsItemVersion } from '../data/repositories/items.repository'

/**
 * What a Restore of a version would do (020-7), for its confirmation: a
 * version goes back into the drafts of every language it holds that is still
 * in the CMS (hidden ones too); languages deleted since are skipped. Of the
 * languages with a draft now, those the version restores are replaced, the
 * others stay as they are. Pure; the server decides again (cms_item_restore).
 */
export interface RestorePlan {
  /** Languages the version is restored into. */
  restored: string[]
  /** Of them, the ones whose draft it replaces. */
  replaced: string[]
  /** Languages with a draft the version does not hold: unchanged. */
  untouched: string[]
  /** Languages of the version deleted from the CMS: skipped. */
  skipped: string[]
}

export function restorePlan(version: Pick<CmsItemVersion, 'locales'>, preview: Pick<CmsItemPreview, 'locales'>): RestorePlan {
  // The preview lists every language of the CMS (hidden ones too), with its draft.
  const known = new Set(preview.locales.map(language => language.locale))
  const drafted = preview.locales.filter(language => language.draftUpdatedAt).map(language => language.locale)
  const restored = version.locales.filter(locale => known.has(locale))
  const restoredSet = new Set(restored)

  return {
    restored,
    replaced: drafted.filter(locale => restoredSet.has(locale)),
    untouched: drafted.filter(locale => !restoredSet.has(locale)),
    skipped: version.locales.filter(locale => !known.has(locale)),
  }
}

/** The rows of a history after "Show more": the new page appended, nothing twice. */
export function mergeVersions(shown: readonly CmsItemVersion[], next: readonly CmsItemVersion[]): CmsItemVersion[] {
  const seen = new Set(shown.map(version => version.revision))
  return [...shown, ...next.filter(version => !seen.has(version.revision))]
}

/**
 * A row opened from Activity is shown apart only while the list does not
 * hold it (after "Show more" it is in the list, once).
 */
export function pinnedVersion(shown: readonly CmsItemVersion[], target: CmsItemVersion | null): CmsItemVersion | null {
  return target && !shown.some(version => version.revision === target.revision) ? target : null
}
