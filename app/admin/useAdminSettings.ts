import { useAsyncData, useRequestEvent } from '#imports'
import { usePermissions } from '../composables/usePermissions'
import { useSiteSettings } from '../composables/useSiteSettings'
import { createSettingsRepository } from '../data/repositories/settings.repository'
import type { SiteSettingsEditState, SiteSettingsSave } from '../types/settings'

/**
 * The Settings page (024): what it edits, read with the session (hidden
 * languages too) only for those who may change settings; one save of the
 * whole form; the owner's analytics switch apart (013).
 *
 * After a save the public settings state (the site name in the sidebar, the
 * site itself) is refreshed best effort: its failure is not a failed save.
 */
export function useAdminSettings() {
  const request = import.meta.server ? useRequestEvent() : undefined
  const repository = createSettingsRepository(request)
  const { can } = usePermissions()
  const { refresh: refreshPublic } = useSiteSettings()
  const query = useAsyncData<SiteSettingsEditState | null>(
    'cms:admin-settings',
    () => can('settings.update') ? repository.getForEdit() : Promise.resolve(null),
  )

  /** Saves the form; returns the new revision. */
  function save(next: SiteSettingsSave): Promise<number> {
    return repository.save(next)
  }

  /** Reads the stored settings again, without touching the loaded state (a conflict check, «Load the latest»). */
  function reload(): Promise<SiteSettingsEditState> {
    return repository.getForEdit()
  }

  /** The owner's analytics switch (013), saved on its own; returns the stored value. */
  async function saveAnalytics(enabled: boolean): Promise<boolean> {
    const saved = await repository.setAnalyticsEnabled(enabled)
    void refreshSite()
    return saved.analyticsEnabled
  }

  async function refreshSite(): Promise<void> {
    await refreshPublic().catch(() => undefined)
  }

  return {
    state: query.data,
    error: query.error,
    pending: query.pending,
    refresh: query.refresh,
    ready: Promise.resolve(query).then(() => undefined),
    save,
    reload,
    saveAnalytics,
    refreshSite,
  }
}
