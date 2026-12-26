<script setup lang="ts">
import { cmsContent } from '#cms/content'
import { onKeyStroke, useMediaQuery, useMounted } from '@vueuse/core'
import { canSeeLanguages } from '../../admin/languages'
import { confirmLeave, discardEditors, editorsHaveUnsavedWork } from '../../admin/session-end'
import { useAdminUnreadSubmissions } from '../../admin/useAdminForms'
import { useAdminI18n } from '../../admin/useAdminI18n'
import { useAdminSessionEnd } from '../../admin/useAdminSessionEnd'
import { useAdminAccessWatch, useAdminPendingUsers } from '../../admin/useAdminUsers'
import type { CmsPermission } from '../../types/auth'

defineProps<{
  title: string
}>()

const { t } = useAdminI18n()
const route = useRoute()
const { logout, user } = useCmsAuth()
const { settings } = useSiteSettings()
const logoutError = ref('')
// What this tab does when the session ends or changes, here or in another tab
// (023): leave with a reason, or keep an open editor's work and ask to sign in again.
const sessionEnd = useAdminSessionEnd()
const { prompt: reloginPrompt, busy: reloginBusy, failure: reloginFailure, failureText: reloginFailureText } = sessionEnd

// The account in the sidebar's foot (023): the name, or the email without one.
const accountName = computed(() => user.value?.displayName || user.value?.email || '')
const accountRole = computed(() => user.value ? t(`cms.roles.${user.value.role}`) : '')

const siteName = computed(() => settings.value?.siteName || t('cms.common.caption'))
const { can } = usePermissions()

// Submissions hold personal data: the item and its number are for owner and admin.
const { unread } = useAdminUnreadSubmissions(computed(() => can('forms.view')))
// People who accepted an invitation and wait for the owner (015): the owner's number.
const { pending: pendingUsers } = useAdminPendingUsers(computed(() => can('users.manage')))
// A suspended or removed member leaves the admin with an explanation (015).
useAdminAccessWatch()

// Below the tablet width the sidebar is a drawer behind a menu button. Closed,
// it is inert (no focus, hidden from screen readers); open, the page behind it
// is inert, so focus stays in the drawer until it closes.
const menuOpen = ref(false)
// Only after mount: the server cannot know the width, and `inert` must render
// the same on both sides for hydration.
const mounted = useMounted()
const narrowQuery = useMediaQuery('(max-width: 767px)')
const narrow = computed(() => mounted.value && narrowQuery.value)
const drawerHidden = computed(() => narrow.value && !menuOpen.value)
const pageHidden = computed(() => narrow.value && menuOpen.value)
const menuButton = ref<{ $el?: HTMLElement } | null>(null)
const drawerClose = ref<{ $el?: HTMLElement } | null>(null)

function openMenu() {
  menuOpen.value = true
  // After the drawer stops being inert. The current page is brought into view:
  // on a low screen the list scrolls and its end would stay hidden otherwise.
  nextTick(() => {
    drawerClose.value?.$el?.focus()
    document.querySelector('.shell__nav .shell__item--current')?.scrollIntoView({ block: 'nearest' })
  })
}

function closeMenu() {
  if (!menuOpen.value) {
    return
  }

  menuOpen.value = false
  nextTick(() => menuButton.value?.$el?.focus())
}

watch(() => route.fullPath, () => {
  menuOpen.value = false
})

watch(narrow, (isNarrow) => {
  if (!isNarrow) {
    menuOpen.value = false
  }
})

onKeyStroke('Escape', () => {
  closeMenu()
})

type Can = (permission: CmsPermission) => boolean

interface NavItem {
  label: string
  icon: string
  to: string
  /** Who sees the item; without it, every member. Visibility only: the page and the database decide. */
  allowed?: (can: Can) => boolean
}

const only = (permission: CmsPermission) => (can: Can) => can(permission)

/** Content appears once the site declares a type with fields and no route (014, C-103). */
const hasContent = cmsContent.types.some(type => type.section === 'content')

// The groups of C-130 (024): what the site holds, what it collects, how the
// CMS itself is run. An empty group is hidden; there are no placeholders.
const groups: { label: string, items: NavItem[] }[] = [
  {
    label: 'cms.shell.groups.content',
    items: [
      { label: 'cms.shell.nav.pages', icon: 'lucide:file', to: '/admin/pages' },
      { label: 'cms.shell.nav.content', icon: 'lucide:layers', to: '/admin/content', allowed: () => hasContent },
      { label: 'cms.shell.nav.media', icon: 'lucide:image', to: '/admin/media' },
      { label: 'cms.shell.nav.texts', icon: 'lucide:languages', to: '/admin/texts' },
    ],
  },
  {
    label: 'cms.shell.groups.website',
    items: [
      { label: 'cms.shell.nav.submissions', icon: 'lucide:inbox', to: '/admin/submissions', allowed: only('forms.view') },
      { label: 'cms.shell.nav.analytics', icon: 'lucide:chart-column', to: '/admin/analytics', allowed: only('analytics.view') },
    ],
  },
  {
    label: 'cms.shell.groups.system',
    items: [
      { label: 'cms.shell.nav.languages', icon: 'lucide:globe', to: '/admin/languages', allowed: canSeeLanguages },
      { label: 'cms.shell.nav.users', icon: 'lucide:users', to: '/admin/users', allowed: only('users.manage') },
      { label: 'cms.shell.nav.activity', icon: 'lucide:activity', to: '/admin/activity', allowed: only('activity.view') },
      { label: 'cms.shell.nav.settings', icon: 'lucide:settings', to: '/admin/settings', allowed: only('settings.update') },
    ],
  },
]

function visible(item: NavItem) {
  return !item.allowed || item.allowed(can)
}

function isCurrent(path: string) {
  if (path === '/admin') {
    return route.path === '/admin'
  }

  return route.path === path || route.path.startsWith(`${path}/`)
}

const loggingOut = ref(false)
const logoutConfirmOpen = ref(false)

/**
 * «Sign out» (024): with unsaved changes of an editor (the Settings form) it
 * asks first. Nothing is dropped and the leave flag is not set until the
 * sign-out succeeded: a failed one keeps the page and its changes as they
 * were, and the button works again. Only that confirmation turns off the
 * browser's «Leave site?»: other guards of the page (unsaved texts of the
 * Texts screen) still ask when nobody confirmed anything.
 */
function onLogout() {
  if (loggingOut.value) {
    return
  }

  if (editorsHaveUnsavedWork()) {
    logoutConfirmOpen.value = true
    return
  }

  void signOut(false)
}

function confirmLogout() {
  logoutConfirmOpen.value = false
  void signOut(true)
}

// Signed out, but the tab stayed: «Stay» in the browser's «Leave site?» (unsaved
// texts), and it asks to sign in again (023). The button works again.
watch(() => sessionEnd.prompt.value, (prompt) => {
  if (prompt && loggingOut.value) {
    loggingOut.value = false
    sessionEnd.signingOutHere(false)
  }
})

/** Signed out: what the person confirmed to lose goes with the page. */
function leaveSignedOut(confirmed: boolean) {
  if (confirmed) {
    confirmLeave()
    discardEditors()
  }

  // A full load, not a client navigation (see useAdminSessionEnd).
  sessionEnd.leave()
}

async function signOut(confirmed: boolean) {
  logoutError.value = ''
  loggingOut.value = true
  sessionEnd.signingOutHere(true, confirmed)

  try {
    await logout()
  } catch {
    if (await sessionEnd.signedOutAnyway()) {
      // The request failed, but the session is gone from this browser: signed out.
      leaveSignedOut(confirmed)
      return
    }

    // The session is still there, so /admin/login would send the user back.
    sessionEnd.signingOutHere(false)
    loggingOut.value = false
    logoutError.value = t('cms.shell.logoutFailed')
    return
  }

  leaveSignedOut(confirmed)
}
</script>

<template>
  <AdminRoot
    class="shell"
    :class="{ 'shell--menu-open': menuOpen }"
  >
    <div
      class="shell__backdrop"
      aria-hidden="true"
      @click="closeMenu"
    />
    <aside
      id="cms-shell-sidebar"
      class="shell__sidebar"
      :inert="drawerHidden || undefined"
    >
      <div class="shell__brand">
        <span
          class="shell__mark"
          aria-hidden="true"
        >
          {{ t('cms.common.mark') }}
        </span>
        <span class="shell__site">{{ siteName }}</span>
        <AdminButton
          ref="drawerClose"
          class="shell__drawer-close"
          type="button"
          variant="ghost"
          size="sm"
          icon-only
          :aria-label="t('cms.shell.closeMenu')"
          aria-controls="cms-shell-sidebar"
          @click="closeMenu"
        >
          <Icon
            name="lucide:x"
            aria-hidden="true"
          />
        </AdminButton>
      </div>

      <nav
        class="shell__nav"
        :aria-label="t('cms.shell.navLabel')"
      >
        <NuxtLink
          to="/admin"
          class="shell__item"
          :class="{ 'shell__item--current': isCurrent('/admin') }"
          :aria-current="isCurrent('/admin') ? 'page' : undefined"
        >
          <Icon
            name="lucide:layout-dashboard"
            aria-hidden="true"
          />
          <span>{{ t('cms.shell.nav.dashboard') }}</span>
        </NuxtLink>
        <NuxtLink
          to="/admin/edit/"
          class="shell__item"
          :prefetch="false"
        >
          <Icon
            name="lucide:square-pen"
            aria-hidden="true"
          />
          <span>{{ t('cms.shell.nav.editSite') }}</span>
        </NuxtLink>

        <div
          v-for="group in groups"
          v-show="group.items.some(visible)"
          :key="group.label"
          class="shell__group"
        >
          <p class="shell__group-label">
            {{ t(group.label) }}
          </p>
          <template
            v-for="item in group.items"
            :key="item.label"
          >
            <NuxtLink
              v-if="visible(item)"
              :to="item.to"
              class="shell__item"
              :class="{ 'shell__item--current': isCurrent(item.to) }"
              :aria-current="isCurrent(item.to) ? 'page' : undefined"
            >
              <Icon
                :name="item.icon"
                aria-hidden="true"
              />
              <span>{{ t(item.label) }}</span>
              <span
                v-if="item.label === 'cms.shell.nav.submissions' && unread > 0"
                class="shell__badge"
              >
                {{ unread > 99 ? '99+' : unread }}
                <span class="shell__visually-hidden">{{ t('cms.submissions.unread') }}</span>
              </span>
              <span
                v-if="item.label === 'cms.shell.nav.users' && pendingUsers > 0"
                class="shell__badge"
              >
                {{ pendingUsers > 99 ? '99+' : pendingUsers }}
                <span class="shell__visually-hidden">{{ t('cms.users.waitingBadge') }}</span>
              </span>
            </NuxtLink>
          </template>
        </div>
      </nav>

      <div class="shell__foot">
        <div class="shell__drawer-tools">
          <AdminLocaleSwitch />
          <AdminButton
            to="/"
            variant="secondary"
            size="sm"
          >
            {{ t('cms.shell.viewSite') }}
          </AdminButton>
        </div>
        <div
          v-if="user"
          class="shell__account-row"
        >
          <NuxtLink
            to="/admin/account"
            class="shell__item shell__account"
            :class="{ 'shell__item--current': isCurrent('/admin/account') }"
            :aria-current="isCurrent('/admin/account') ? 'page' : undefined"
            :title="`${accountName} · ${accountRole}`"
          >
            <Icon
              name="lucide:circle-user"
              aria-hidden="true"
            />
            <span class="shell__account-text">
              <span class="shell__account-name">{{ accountName }}</span>
              <span class="shell__account-role">{{ accountRole }}</span>
            </span>
            <span class="shell__visually-hidden">{{ t('cms.account.title') }}</span>
          </NuxtLink>
          <AdminButton
            class="shell__logout"
            type="button"
            variant="ghost"
            size="sm"
            icon-only
            :aria-label="t('cms.common.logout')"
            :title="t('cms.common.logout')"
            :loading="loggingOut"
            @click="onLogout"
          >
            <Icon
              name="lucide:log-out"
              aria-hidden="true"
            />
          </AdminButton>
        </div>
      </div>
    </aside>

    <div
      class="shell__main"
      :inert="pageHidden || undefined"
    >
      <AdminSiteClosedBanner />
      <header class="shell__header">
        <AdminButton
          ref="menuButton"
          class="shell__menu"
          type="button"
          variant="ghost"
          size="sm"
          icon-only
          :aria-label="t('cms.shell.menu')"
          aria-controls="cms-shell-sidebar"
          :aria-expanded="menuOpen ? 'true' : 'false'"
          @click="openMenu"
        >
          <Icon
            name="lucide:menu"
            aria-hidden="true"
          />
        </AdminButton>
        <h1 class="shell__title">
          {{ title }}
        </h1>
        <div class="shell__tools">
          <AdminButton
            to="/"
            variant="ghost"
            size="sm"
          >
            {{ t('cms.shell.viewSite') }}
          </AdminButton>
          <div class="shell__locale">
            <AdminLocaleSwitch />
          </div>
        </div>
      </header>
      <div class="shell__content">
        <AdminAlert
          v-if="logoutError"
          class="shell__alert"
          tone="danger"
          :title="logoutError"
          dismissible
          @dismiss="logoutError = ''"
        />
        <slot />
      </div>
    </div>
    <AdminToasts />
    <AdminSiteAccessDialog />
    <AdminDialog
      v-model:open="logoutConfirmOpen"
      :title="t('cms.shell.logoutUnsaved.title')"
    >
      <p class="shell__dialog-text">
        {{ t('cms.shell.logoutUnsaved.body') }}
      </p>
      <template #footer>
        <AdminButton
          variant="secondary"
          size="md"
          @click="logoutConfirmOpen = false"
        >
          {{ t('cms.shell.logoutUnsaved.stay') }}
        </AdminButton>
        <AdminButton
          variant="destructive"
          size="md"
          @click="confirmLogout"
        >
          {{ t('cms.shell.logoutUnsaved.confirm') }}
        </AdminButton>
      </template>
    </AdminDialog>
    <AdminReloginDialog
      v-if="sessionEnd.showsPrompt.value && reloginPrompt"
      :email="reloginPrompt.email"
      :other-account="reloginPrompt.otherAccount"
      :editor-work="reloginPrompt.editorWork"
      :busy="reloginBusy"
      :error="reloginFailureText"
      :error-on-password="reloginFailure?.password ?? false"
      @sign-in="sessionEnd.signIn"
      @leave="sessionEnd.leaveWithoutSaving"
    />
  </AdminRoot>
</template>

<style scoped>
.shell {
  display: flex;
  height: 100vh;
  overflow: hidden;
}

.shell__sidebar {
  display: flex;
  flex: none;
  flex-direction: column;
  width: var(--cms-sidebar-width);
  height: 100%;
  background: var(--cms-neutral-900);
  color: var(--cms-neutral-0);
}

.shell__brand {
  display: flex;
  align-items: center;
  gap: var(--cms-space-2);
  height: var(--cms-shell-bar);
  padding: 0 var(--cms-space-4);
  border-bottom: var(--cms-border-width) solid var(--cms-neutral-800);
}

.shell__mark {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: var(--cms-space-6);
  height: var(--cms-space-6);
  border-radius: var(--cms-radius-sm);
  background: var(--cms-primary);
  color: var(--cms-primary-foreground);
  font-size: var(--cms-type-micro-size);
  font-weight: 700;
  line-height: 1;
}

.shell__site {
  overflow: hidden;
  font-size: var(--cms-type-body-small-size);
  font-weight: var(--cms-type-h4-weight);
  line-height: var(--cms-type-body-small-line);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.shell__nav {
  flex: 1;
  min-height: 0;
  padding: var(--cms-space-2) 0;
  overflow: auto;
}

.shell__group {
  padding-top: var(--cms-space-3);
}

.shell__group-label {
  margin: 0;
  padding: var(--cms-space-2) var(--cms-space-4) var(--cms-space-1);
  /* neutral-500 on neutral-900 is 4.9:1, enough for small text (WCAG AA). */
  color: var(--cms-neutral-500);
  font-size: var(--cms-type-caption-size);
  font-weight: var(--cms-type-label-small-weight);
  line-height: var(--cms-type-caption-line);
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.shell__item {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--cms-space-3);
  width: 100%;
  height: var(--cms-control-md);
  padding: 0 var(--cms-space-3);
  border-radius: var(--cms-radius-sm);
  color: rgb(255 255 255 / 72%);
  font-size: var(--cms-type-body-size);
  font-weight: var(--cms-type-body-weight);
  line-height: var(--cms-type-label-large-line);
  text-decoration: none;
}

.shell__item :deep(svg) {
  flex: none;
  width: var(--cms-icon-size);
  height: var(--cms-icon-size);
}

.shell__item:hover {
  background: var(--cms-sidebar-active);
  color: var(--cms-neutral-0);
}

.shell__item:focus-visible {
  outline: 2px solid var(--cms-primary);
  outline-offset: -2px;
}

.shell__item--current {
  background: var(--cms-sidebar-active);
  color: var(--cms-neutral-0);
  font-weight: var(--cms-type-label-weight);
}

.shell__item--current::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 3px;
  background: var(--cms-primary);
}

.shell__visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.shell__alert {
  margin-bottom: var(--cms-space-4);
}

.shell__foot {
  padding: var(--cms-space-1) 0;
  border-top: var(--cms-border-width) solid var(--cms-neutral-800);
}

.shell__account {
  height: auto;
  min-height: var(--cms-control-md);
  padding-block: var(--cms-space-2);
}

.shell__account-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.shell__account-name,
.shell__account-role {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.shell__account-name {
  color: var(--cms-neutral-0);
}

.shell__account-role {
  /* neutral-400 on neutral-900 keeps small text above 4.5:1. */
  color: var(--cms-neutral-400);
  font-size: var(--cms-type-caption-size);
  line-height: var(--cms-type-caption-line);
}

/* The account and «Sign out» side by side: the link takes the row, the button a fixed square. */
.shell__account-row {
  display: flex;
  align-items: center;
  gap: var(--cms-space-1);
  padding-inline-end: var(--cms-space-2);
}

.shell__account-row .shell__account {
  flex: 1;
  min-width: 0;
}

.shell__logout {
  flex: none;
  /* neutral-400 on neutral-900 stays above 4.5:1; the hover matches the items. */
  color: var(--cms-neutral-400);
}

.shell__logout:hover:not(:disabled) {
  background: var(--cms-sidebar-active);
  color: var(--cms-neutral-0);
}

.shell__dialog-text {
  margin: 0;
}

.shell__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  overflow: auto;
}

.shell__header {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: var(--cms-space-4);
  height: var(--cms-shell-bar);
  padding: 0 var(--cms-space-6);
  border-bottom: var(--cms-border-width) solid var(--cms-border);
  background: var(--cms-card);
}

.shell__title {
  margin: 0;
  font-size: var(--cms-type-h2-size);
  font-weight: var(--cms-type-h2-weight);
  line-height: var(--cms-type-h2-line);
}

.shell__tools {
  display: flex;
  align-items: center;
  gap: var(--cms-space-3);
}

.shell__content {
  flex: 1;
  padding: var(--cms-space-6);
}
.shell__badge {
  margin-left: auto;
  min-width: var(--cms-space-5);
  padding: 0 var(--cms-space-1);
  border-radius: var(--cms-radius-full);
  background: var(--cms-primary);
  color: var(--cms-primary-foreground);
  font-size: var(--cms-type-micro-size);
  font-weight: 700;
  line-height: var(--cms-space-5);
  text-align: center;
}

.shell__menu,
.shell__drawer-close,
.shell__backdrop,
.shell__drawer-tools {
  display: none;
}

/* Phones and small tablets: the sidebar slides in over the page. */
@media (max-width: 767px) {
  .shell__sidebar {
    position: fixed;
    inset: 0 auto 0 0;
    z-index: 40;
    max-width: 85vw;
    transform: translateX(-100%);
    transition: transform 0.2s ease;
  }

  .shell--menu-open .shell__sidebar {
    transform: none;
  }

  .shell--menu-open .shell__backdrop {
    display: block;
    position: fixed;
    inset: 0;
    z-index: 39;
    background: rgb(0 0 0 / 40%);
  }

  .shell__menu {
    display: inline-flex;
    flex: none;
  }

  .shell__drawer-close {
    display: inline-flex;
    flex: none;
    margin-inline-start: auto;
    color: var(--cms-neutral-0);
  }

  .shell__header {
    gap: var(--cms-space-2);
    padding: 0 var(--cms-space-3);
  }

  .shell__title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    font-size: var(--cms-type-h3-size);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* The tools of the header live in the drawer on phones. */
  .shell__tools {
    display: none;
  }

  /* The language label is grey by default; on the dark drawer it needs light text (a .admin-select--label-inline rule outweighs a plain one). */
  .shell__drawer-tools :deep(.admin-select--label-inline .admin-select__label) {
    color: var(--cms-neutral-300);
  }

  .shell__drawer-tools {
    display: grid;
    gap: var(--cms-space-2);
    padding: var(--cms-space-3) var(--cms-space-4);
    border-bottom: var(--cms-border-width) solid var(--cms-neutral-800);
  }

  .shell__content {
    padding: var(--cms-space-4);
  }
}

/*
 * A low phone (landscape, keyboard): the list keeps a minimum height and the
 * whole drawer scrolls, instead of the list being squeezed to nothing between
 * the brand and the footer.
 */
@media (max-width: 767px) and (max-height: 560px) {
  .shell__sidebar {
    overflow-y: auto;
  }

  .shell__nav {
    flex: 1 0 9rem;
  }
}

@media (max-width: 767px) and (prefers-reduced-motion: reduce) {
  .shell__sidebar {
    transition: none;
  }
}
</style>
