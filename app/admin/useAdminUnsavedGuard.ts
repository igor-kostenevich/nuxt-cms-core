import { onBeforeUnmount, onMounted, ref } from 'vue'
import { onBeforeRouteLeave, type RouteLocationNormalized } from 'vue-router'
import { navigateTo } from '#imports'
import { leaveConfirmed, registerEditorGuard, type EditorGuard } from './session-end'

/**
 * Unsaved changes of an admin form (024, Settings), on top of the session
 * coordinator of 023, not a new one:
 *
 * - leaving within the admin (a menu item, Back) asks in the CMS's dialog;
 * - a reload or closing the tab gets the browser's question, only with changes
 *   and not after «Leave without saving» was confirmed elsewhere;
 * - the form is an editor host of the coordinator: when the session ends or
 *   changes it pauses (no saving) and keeps its changes for the same account,
 *   or drops them when the person leaves.
 *
 * Leaving inside the admin is a client navigation: it never sets the global
 * leave flag (confirmLeave), which is only for a full load that follows at once.
 */
export function useAdminUnsavedGuard(host: EditorGuard) {
  const asking = ref(false)
  let target: RouteLocationNormalized | null = null
  let leaving = false

  onBeforeRouteLeave((to, from) => {
    if (leaving || to.path === from.path || !host.hasUnsavedWork() || leaveConfirmed()) {
      return true
    }

    target = to
    asking.value = true
    return false
  })

  /** «Leave without saving»: goes where the person was going. */
  function leave() {
    const next = target
    asking.value = false
    target = null

    if (next) {
      leaving = true
      host.discard()
      void navigateTo(next.fullPath)
    }
  }

  function stay() {
    asking.value = false
    target = null
  }

  function onBeforeUnload(event: BeforeUnloadEvent) {
    if (host.hasUnsavedWork() && !leaveConfirmed()) {
      event.preventDefault()
    }
  }

  let unregister: (() => void) | null = null

  // Not at setup: the page is rendered on the server too, where there is no window.
  onMounted(() => {
    window.addEventListener('beforeunload', onBeforeUnload)
    unregister = registerEditorGuard(host)
  })

  onBeforeUnmount(() => {
    window.removeEventListener('beforeunload', onBeforeUnload)
    unregister?.()
  })

  return { asking, leave, stay }
}
