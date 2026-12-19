import { refreshNuxtData, useNuxtApp, useNuxtData, useRouter } from '#imports'
import type { RouteLocationRaw } from 'vue-router'
import { CMS_SESSION_KEY, type CmsAuthSnapshot } from '../auth/access'
import { useCmsAuth } from '../composables/useCmsAuth'

/** The snapshot with this user's name replaced; null when it is not that user's. */
export function snapshotWithName(snapshot: CmsAuthSnapshot | null | undefined, userId: string, name: string): CmsAuthSnapshot | null {
  return snapshot?.user && snapshot.user.id === userId
    ? { ...snapshot, user: { ...snapshot.user, displayName: name } }
    : null
}

/**
 * The Nuxt side of the session snapshot for the session coordinator and «My
 * account» (023): the one place that knows how the snapshot is cached and
 * refreshed. The logic around it depends only on this, so it is tested
 * without Nuxt's internals.
 */
export function useAdminSessionState() {
  const nuxtApp = useNuxtApp()
  const router = useRouter()
  const { user, error } = useCmsAuth()
  const { data } = useNuxtData<CmsAuthSnapshot>(CMS_SESSION_KEY)

  return {
    /** The CMS user of the snapshot (null: none, or not an active member). */
    user,

    /** Reads the snapshot again; false when it could not be read (it then keeps the last one, useCmsAuth). */
    async refresh(): Promise<boolean> {
      await refreshNuxtData(CMS_SESSION_KEY)
      return !error.value
    },

    /**
     * A name the server has just stored, put into the snapshot that could not
     * be read again (C-5) — also where a later failed read falls back to, so it
     * does not bring the old name back (C-11). Nothing else changes.
     */
    putName(userId: string, name: string) {
      const next = snapshotWithName(data.value, userId, name)

      if (next) {
        data.value = next
        nuxtApp.payload.data[CMS_SESSION_KEY] = next
      }
    },

    /** The current route: its full path and path. */
    route: () => router.currentRoute.value,

    /** An address for a location, with the app's base. */
    href: (location: RouteLocationRaw) => router.resolve(location).href,
  }
}
