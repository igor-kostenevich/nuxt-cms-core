import { computed, ref, watch, type Ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CmsDataError } from '../app/data/errors'

// Visitor access in the admin (025): the state shown never claims an open
// site the database has not confirmed. `useAsyncData` empties its data when a
// read fails; that must not read as «open».

const store = new Map<string, Ref<unknown>>()
const settings = ref<{ maintenanceMode: boolean } | undefined>(undefined)
// What the database holds; a refresh reads it into the settings.
let stored = true
const refresh = vi.fn(async () => {
  settings.value = { maintenanceMode: stored }
})
const repository = {
  setMaintenanceMode: vi.fn<(enabled: boolean) => Promise<boolean>>(),
  getMaintenanceMode: vi.fn<() => Promise<boolean>>(),
}
const toast = vi.fn()

// `#imports` is rewritten to the modules themselves in tests: useState is mocked there.
const useState = (key: string, init: () => unknown) => {
  if (!store.has(key)) {
    store.set(key, ref(init()))
  }

  return store.get(key)
}
vi.mock('#imports', () => ({ computed, watch, useState }))
vi.mock('../node_modules/nuxt/dist/app/composables/state.js', () => ({ useState }))
vi.mock('../app/composables/usePermissions', () => ({ usePermissions: () => ({ can: () => true }) }))
vi.mock('../app/composables/useSiteSettings', () => ({ useSiteSettings: () => ({ settings, refresh }) }))
vi.mock('../app/data/repositories/settings.repository', () => ({ createSettingsRepository: () => repository }))
vi.mock('../app/admin/useAdminI18n', () => ({ useAdminI18n: () => ({ t: (key: string) => key }) }))
vi.mock('../app/admin/useAdminToast', () => ({ useAdminToast: () => ({ toast }) }))

const { useAdminSiteAccess } = await import('../app/admin/useAdminSiteAccess')

beforeEach(() => {
  store.clear()
  stored = true
  settings.value = { maintenanceMode: true }
  refresh.mockReset().mockImplementation(async () => {
    settings.value = { maintenanceMode: stored }
  })
  repository.setMaintenanceMode.mockReset()
  repository.getMaintenanceMode.mockReset()
  toast.mockReset()
})

describe('useAdminSiteAccess', () => {
  it('MNT-BANNER-ERR-02: a failed read keeps the site shown as closed', async () => {
    const access = useAdminSiteAccess()
    expect(access.closed.value).toBe(true)

    // A failed refresh: useAsyncData resets its data.
    settings.value = undefined
    await Promise.resolve()
    expect(access.closed.value).toBe(true)
  })

  it('MNT-BANNER-ERR-01: offline, «Open» stays in the dialog with an error and the site stays closed', async () => {
    repository.setMaintenanceMode.mockRejectedValue(new TypeError('Failed to fetch'))
    repository.getMaintenanceMode.mockRejectedValue(new CmsDataError('unknown', 'offline'))
    const access = useAdminSiteAccess()

    access.request('open')
    await access.confirm()

    expect(access.dialog.value).toBe('open')
    expect(access.error.value).not.toBeNull()
    expect(access.pending.value).toBe(false)
    expect(access.closed.value).toBe(true)
    expect(toast).not.toHaveBeenCalled()
  })

  it('a lost answer: the stored value is already the target, so it is a success', async () => {
    repository.setMaintenanceMode.mockImplementation(async () => {
      stored = false
      throw new TypeError('Failed to fetch')
    })
    repository.getMaintenanceMode.mockImplementation(async () => stored)
    const access = useAdminSiteAccess()

    access.request('open')
    await access.confirm()

    expect(access.dialog.value).toBeNull()
    expect(access.closed.value).toBe(false)
    expect(toast).toHaveBeenCalledOnce()
  })

  it('a refusal of the database is not read again', async () => {
    repository.setMaintenanceMode.mockRejectedValue(new CmsDataError('permission_denied', 'no'))
    const access = useAdminSiteAccess()

    access.request('open')
    await access.confirm()

    expect(repository.getMaintenanceMode).not.toHaveBeenCalled()
    expect(access.dialog.value).toBe('open')
    expect(access.closed.value).toBe(true)
  })

  it('a success shows the stored value even when the read after it fails', async () => {
    repository.setMaintenanceMode.mockResolvedValue(false)
    refresh.mockRejectedValue(new Error('offline'))
    const access = useAdminSiteAccess()

    access.request('open')
    await access.confirm()

    expect(access.closed.value).toBe(false)
    expect(access.dialog.value).toBeNull()
  })

  it('MNT-CONCURRENT-02: another admin reopens right after this close; the read after the action wins', async () => {
    stored = false
    settings.value = { maintenanceMode: false }
    repository.setMaintenanceMode.mockImplementation(async () => {
      stored = true
      return true
    })
    const access = useAdminSiteAccess()

    access.request('close')
    // B opens the site again before this tab reads it back.
    refresh.mockImplementationOnce(async () => {
      stored = false
      settings.value = { maintenanceMode: false }
    })
    await access.confirm()
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(access.closed.value).toBe(false)
  })

  it('a consumer mounted later does not overwrite the known state with older settings', async () => {
    repository.setMaintenanceMode.mockResolvedValue(false)
    refresh.mockRejectedValue(new Error('offline'))
    const first = useAdminSiteAccess()

    first.request('open')
    await first.confirm()
    const second = useAdminSiteAccess()

    expect(second.closed.value).toBe(false)
  })
})
