import { computed, useState, watch } from '#imports'
import { usePermissions } from '../composables/usePermissions'
import { useSiteSettings } from '../composables/useSiteSettings'
import { CmsDataError } from '../data/errors'
import { createSettingsRepository } from '../data/repositories/settings.repository'
import { adminErrorKey } from './error-key'
import { useAdminI18n } from './useAdminI18n'
import { useAdminToast } from './useAdminToast'

/**
 * Visitor access of the site (025, C-140): the one place that closes and
 * opens it, for the banner of the shell, the section of Settings and their
 * shared dialog. Nothing is changed before the database confirms it; the
 * Settings form and its revision are never touched.
 *
 * The state comes from the public settings (`useSiteSettings`): what the site
 * itself reads. It is read again on focus, on a return to the tab, on a route
 * change and after an action (AdminSiteClosedBanner). A failed read keeps the
 * last known state: `useAsyncData` empties its data on an error, which would
 * otherwise read as an open site.
 */

export type SiteAccessAction = 'close' | 'open'

interface SiteAccessState {
  /** The confirmation shown, or null. */
  dialog: SiteAccessAction | null
  pending: boolean
  /** Translation key of the last failure, shown in the dialog. */
  error: string | null
}

export function useAdminSiteAccess() {
  const { t } = useAdminI18n()
  const { can } = usePermissions()
  const { settings, refresh } = useSiteSettings()
  const toast = useAdminToast()
  const state = useState<SiteAccessState>('cms:admin-site-access', () => ({ dialog: null, pending: false, error: null }))
  const known = useState<boolean | null>('cms:admin-site-closed', () => null)

  // A read value replaces the known one; a consumer mounted later does not
  // overwrite it with what its settings held before.
  watch(() => settings.value?.maintenanceMode, (value) => {
    if (typeof value === 'boolean') {
      known.value = value
    }
  })

  if (known.value === null && typeof settings.value?.maintenanceMode === 'boolean') {
    known.value = settings.value.maintenanceMode
  }

  /** True while the site is closed for visitors, as last read. */
  const closed = computed(() => known.value === true)
  /** Owner and admin (`settings.update`); the database decides. */
  const canManage = computed(() => can('settings.update'))

  function request(action: SiteAccessAction) {
    if (state.value.pending) {
      return
    }

    state.value = { dialog: action, pending: false, error: null }
  }

  function dismiss() {
    if (!state.value.pending) {
      state.value = { dialog: null, pending: false, error: null }
    }
  }

  /**
   * Reads the state again; a failure keeps what is shown. The read value is
   * taken even when it equals the previous settings (the watch would not
   * fire): another admin may have changed it back after this tab's action.
   */
  async function reload(): Promise<void> {
    try {
      await refresh()
    } catch {
      // Shown as it was; the next focus or route change tries again.
      return
    }

    const value = settings.value?.maintenanceMode

    if (typeof value === 'boolean') {
      known.value = value
    }
  }

  /** The stored value, or null when it cannot be read. */
  async function readStored(): Promise<boolean | null> {
    try {
      return await createSettingsRepository().getMaintenanceMode()
    } catch {
      return null
    }
  }

  function succeed(action: SiteAccessAction, value: boolean) {
    known.value = value
    state.value = { dialog: null, pending: false, error: null }
    toast.toast(t(action === 'close' ? 'cms.maintenance.toast.closed' : 'cms.maintenance.toast.opened'), { tone: 'success', long: true })
    void reload()
  }

  async function confirm(): Promise<void> {
    const action = state.value.dialog

    if (!action || state.value.pending) {
      return
    }

    const target = action === 'close'
    state.value = { dialog: action, pending: true, error: null }

    let stored: boolean

    try {
      stored = await createSettingsRepository().setMaintenanceMode(target)
    } catch (cause) {
      // A refusal of the database is certain; anything else (the network) may
      // have been written: the stored value decides, if it can be read.
      const uncertain = !(cause instanceof CmsDataError) || cause.code === 'unknown'

      if (uncertain && await readStored() === target) {
        succeed(action, target)
        return
      }

      state.value = { dialog: action, pending: false, error: adminErrorKey(cause) }
      return
    }

    succeed(action, stored)
  }

  return {
    closed,
    canManage,
    dialog: computed(() => state.value.dialog),
    pending: computed(() => state.value.pending),
    error: computed(() => state.value.error),
    request,
    dismiss,
    confirm,
    reload,
  }
}
