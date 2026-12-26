<script setup lang="ts">
import { computed, nextTick, ref, useId, useTemplateRef } from 'vue'
import { onClickOutside, useEventListener } from '@vueuse/core'
import { awaitingAdmin } from '../admin/publish-access'
import { useAdminI18n } from '../admin/useAdminI18n'
import { useAdminSiteAccess } from '../admin/useAdminSiteAccess'
import { useAdminToast } from '../admin/useAdminToast'
import { isAdminPath } from '../auth/paths'
import { useEditor } from './inject'
import { pagePath, pageTitle } from './page-title'
import { useEditorSession } from './session'
import { useEditorUi } from './ui'
import LocaleSwitcher from './LocaleSwitcher.vue'

const props = defineProps<{
  title: string
  path: string
  /** The page has no CMS content: nothing to edit or save. */
  unbound: boolean
  /** The session edits an entry (not a page): it can be deleted from here when it is off the site. */
  entry?: boolean
}>()

const { t } = useAdminI18n()
const { can } = usePermissions()
const { engine, view } = useEditor()
const session = useEditorSession()
const ui = useEditorUi()
const router = useRouter()
const uid = useId()

const isMac = import.meta.client && /Mac|iPhone|iPad/.test(navigator.platform)
const mod = isMac ? '⌘' : 'Ctrl+'

const canPublish = computed(() => can('pages.publish'))

// The site is closed for visitors (025): a mark only; it is reopened from the
// admin. On narrow screens the text folds into the button, a tap explains it.
// Read again on a return to the tab, as the banner of the admin does.
const siteAccess = useAdminSiteAccess()
const siteClosed = siteAccess.closed
useEventListener(() => window, 'focus', () => void siteAccess.reload())
useEventListener(() => document, 'visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    void siteAccess.reload()
  }
})
const closedOpen = ref(false)
const closedBox = useTemplateRef<HTMLElement>('closedBox')
onClickOutside(closedBox, () => {
  closedOpen.value = false
})
const toasts = useAdminToast()

/** Takes the entry off the site; Edit Mode stays open on it, now a draft with Publish to put it back. */
async function takeOffEntry() {
  const name = session.entryName()

  if (await session.takeOff()) {
    ui.toast(t('cms.pages.type.archived', { title: name }), { tone: 'success' })
  }
}

/** Deletes the entry for good (asked here) and leaves for where Edit Mode was opened from. */
async function removeEntry() {
  const name = session.entryName()

  if (await session.remove(name)) {
    toasts.toast(t('cms.editor.remove.done', { title: name }), { tone: 'success' })
    await session.exit()
  }
}
const disabled = computed(() => props.unbound || engine.readOnly.value || engine.status.value !== 'ready')

type StatusTone = 'neutral' | 'warning' | 'info' | 'success' | 'error'

const status = computed<{ text: string, tone: StatusTone }>(() => {
  if (props.unbound || engine.readOnly.value) {
    return { text: t('cms.editor.status.readOnly'), tone: 'neutral' }
  }

  if (engine.status.value !== 'ready') {
    return { text: t('cms.editor.status.loading'), tone: 'neutral' }
  }

  if (engine.saveStatus.value === 'saving') {
    return { text: t('cms.editor.status.saving'), tone: 'info' }
  }

  if (engine.saveStatus.value === 'error' && engine.dirty.value) {
    return { text: t('cms.editor.status.error'), tone: 'error' }
  }

  if (engine.dirty.value) {
    return { text: t('cms.editor.status.unsaved'), tone: 'warning' }
  }

  // As in the lists: an entry taken off the site is a draft; a published one
  // with a newer draft has changes.
  if (engine.offSite.value || (engine.hasDraft.value && !engine.publishedAt.value)) {
    return { text: t('cms.editor.status.draft'), tone: 'info' }
  }

  if (engine.hasDraft.value) {
    return { text: t('cms.editor.status.changed'), tone: 'info' }
  }

  return { text: t('cms.editor.status.published'), tone: 'success' }
})

const statusOpen = ref(false)
const statusBox = useTemplateRef<HTMLElement>('statusBox')

onClickOutside(statusBox, () => {
  statusOpen.value = false
})

/** Announced to screen readers: only outcomes, not every keystroke's "Unsaved". */
const announcement = computed(() => status.value.tone === 'error' || engine.saveStatus.value === 'saved'
  ? status.value.text
  : '')

/**
 * An editor's saved changes wait for an owner or admin (020-4): said where
 * Publish would be, so the work does not seem lost when the button is not there.
 */
const awaiting = computed(() => !disabled.value && awaitingAdmin({
  canPublish: canPublish.value,
  hasUnpublished: engine.hasUnpublished.value,
  dirty: engine.dirty.value,
}))

// Publish stays clickable with issues: a click goes to the first one.
const publishDisabled = computed(() => disabled.value || !engine.hasUnpublished.value || engine.publishing.value)

// ── Issues ────────────────────────────────────────────────────────────

const issuesOpen = ref(false)
const issuesBox = useTemplateRef<HTMLElement>('issuesBox')

onClickOutside(issuesBox, () => {
  issuesOpen.value = false
})

function issueText(issue: (typeof engine.issues.value)[number]) {
  const name = issue.label ?? issue.key
  return t(`cms.editor.issues.${issue.kind}`, { name })
}

const issuesLabel = computed(() => t('cms.editor.status.issues', { count: engine.issues.value.length }))

function goToIssue(fieldId: string) {
  issuesOpen.value = false
  session.focusIssue(fieldId)
}

// ── Page switcher ─────────────────────────────────────────────────────

const pagesOpen = ref(false)
const pagesBox = useTemplateRef<HTMLElement>('pagesBox')

onClickOutside(pagesBox, () => {
  pagesOpen.value = false
})

/** Static routes of the Client Project; Edit Mode cannot guess dynamic params. */
const pages = computed(() => router.getRoutes()
  // An optional segment (`[[locale]]`) is left out: `/:locale?/about` opens as `/about`.
  .map(route => ({ route, path: pagePath(route.path) }))
  .filter(({ route, path }) => !isAdminPath(path) && !path.includes(':') && route.components?.default)
  .map(({ route, path }) => ({ path, title: pageTitle(route, t('cms.editor.pages.home')) }))
  .filter((page, index, list) => list.findIndex(other => other.path === page.path) === index)
  .sort((a, b) => a.path.localeCompare(b.path)))

async function togglePages() {
  pagesOpen.value = !pagesOpen.value

  if (pagesOpen.value) {
    await nextTick()
    pagesBox.value?.querySelector<HTMLElement>('[aria-current="page"], .pages__item')?.focus()
  }
}

function closePages() {
  pagesOpen.value = false
  pagesBox.value?.querySelector<HTMLElement>('.tb-page')?.focus()
}

function openPage(path: string) {
  pagesOpen.value = false
  void session.goTo(path)
}

// ── More (phones only: the toggle is hidden where the actions fit in the row) ──

const moreOpen = ref(false)
const moreBox = useTemplateRef<HTMLElement>('moreBox')

onClickOutside(moreBox, () => {
  moreOpen.value = false
})

async function toggleMore() {
  moreOpen.value = !moreOpen.value

  if (moreOpen.value) {
    await nextTick()
    moreBox.value?.querySelector<HTMLElement>('.tb-more__list button:not(:disabled)')?.focus()
  }
}

/** Esc closes an open menu and stays there; otherwise it goes on to Edit Mode. */
function closeMore(event: KeyboardEvent) {
  if (!moreOpen.value) {
    return
  }

  event.stopPropagation()
  moreOpen.value = false
  moreBox.value?.querySelector<HTMLElement>('.tb-more__toggle')?.focus()
}

/** An action taken from the menu closes it. */
function onMoreClick(event: MouseEvent) {
  if ((event.target as HTMLElement | null)?.closest('button')) {
    moreOpen.value = false
  }
}

// ── Actions ───────────────────────────────────────────────────────────

async function togglePreview() {
  session.blurActiveField()
  view.setPreview(!view.preview.value)
  // The button that was clicked is gone; focus its counterpart.
  await nextTick()
  document.querySelector<HTMLElement>(view.preview.value ? '[data-preview-exit]' : '[data-preview-enter]')?.focus()
}

async function discard() {
  const choice = await ui.confirm({
    title: t('cms.editor.discard.title'),
    body: t('cms.editor.discard.body'),
    confirm: t('cms.editor.discard.confirm'),
    cancel: t('cms.editor.leave.cancel'),
    destructive: true,
  })

  if (choice === 'confirm') {
    engine.discard()
  }
}
</script>

<template>
  <div
    v-if="view.preview.value"
    class="preview-pill"
  >
    <span class="preview-pill__label">
      <Icon
        name="lucide:eye"
        aria-hidden="true"
      />
      {{ t('cms.editor.toolbar.preview') }}
    </span>
    <AdminButton
      variant="primary"
      size="sm"
      class="preview-pill__exit"
      data-preview-exit
      @click="togglePreview"
    >
      {{ t('cms.editor.toolbar.exitPreview') }}
      <kbd class="tb-kbd">Esc</kbd>
    </AdminButton>
  </div>

  <header
    v-else
    class="toolbar"
    :aria-label="t('cms.editor.toolbar.label')"
  >
    <div class="toolbar__start">
      <AdminButton
        variant="secondary"
        size="md"
        class="tb-square-narrow"
        @click="session.exit()"
      >
        <template #leading>
          <Icon
            name="lucide:x"
            aria-hidden="true"
          />
        </template>
        <span class="tb-label">{{ t('cms.editor.toolbar.exit') }}</span>
      </AdminButton>
      <div
        v-if="siteClosed"
        ref="closedBox"
        class="tb-closed"
        @keydown.esc.stop="closedOpen = false"
      >
        <button
          type="button"
          class="tb-closed__button"
          :aria-expanded="closedOpen"
          :aria-controls="`${uid}-closed`"
          :aria-label="t('cms.maintenance.editorBadgeHint')"
          @click="closedOpen = !closedOpen"
        >
          <Icon
            name="lucide:triangle-alert"
            aria-hidden="true"
          />
          <span
            class="tb-closed__text"
            aria-hidden="true"
          >{{ t('cms.maintenance.editorBadge') }}</span>
        </button>
        <p
          v-if="closedOpen"
          :id="`${uid}-closed`"
          class="tb-popover tb-closed__hint"
        >
          {{ t('cms.maintenance.editorBadgeHint') }}
        </p>
      </div>
    </div>

    <div class="toolbar__center">
      <div class="tb-group">
        <AdminButton
          variant="ghost"
          size="md"
          icon-only
          :disabled="!engine.canUndo.value"
          :title="`${t('cms.editor.toolbar.undo')} (${mod}Z)`"
          :aria-label="t('cms.editor.toolbar.undo')"
          @click="session.blurActiveField(); engine.undo()"
        >
          <Icon
            name="lucide:undo-2"
            aria-hidden="true"
          />
        </AdminButton>
        <AdminButton
          variant="ghost"
          size="md"
          icon-only
          :disabled="!engine.canRedo.value"
          :title="`${t('cms.editor.toolbar.redo')} (${mod}⇧Z)`"
          :aria-label="t('cms.editor.toolbar.redo')"
          @click="session.blurActiveField(); engine.redo()"
        >
          <Icon
            name="lucide:redo-2"
            aria-hidden="true"
          />
        </AdminButton>
      </div>

      <span
        class="tb-divider"
        aria-hidden="true"
      />

      <div
        ref="pagesBox"
        class="pages"
        @keydown.esc.stop="closePages"
      >
        <button
          type="button"
          class="tb-page"
          :aria-expanded="pagesOpen"
          :aria-controls="`${uid}-pages`"
          :title="t('cms.editor.toolbar.pages')"
          @click="togglePages"
        >
          <Icon
            name="lucide:globe"
            class="tb-page__icon"
            aria-hidden="true"
          />
          <span class="tb-page__title">{{ title }}</span>
          <Icon
            name="lucide:chevron-down"
            class="tb-page__chevron"
            aria-hidden="true"
          />
        </button>
        <ul
          v-if="pagesOpen"
          :id="`${uid}-pages`"
          class="tb-popover pages__list"
          :aria-label="t('cms.editor.toolbar.pages')"
        >
          <li
            v-for="page in pages"
            :key="page.path"
          >
            <button
              type="button"
              class="pages__item"
              :aria-current="page.path === path ? 'page' : undefined"
              @click="openPage(page.path)"
            >
              <span>{{ page.title }}</span>
              <span
                class="pages__path"
                translate="no"
              >{{ page.path }}</span>
            </button>
          </li>
        </ul>
      </div>

      <LocaleSwitcher
        v-if="!unbound"
        class="tb-locales"
      />

      <!-- Where the work stands: in the middle of one row, at the start of the second row of a narrow bar. -->
      <div class="tb-state">
        <span
          class="tb-status"
          :class="`tb-status--${status.tone}`"
        >
          <span
            class="tb-status__dot"
            aria-hidden="true"
          />
          <span class="tb-status__text">{{ status.text }}</span>
        </span>
        <!-- A phone has room for the dot only: a tap says what it means. -->
        <div
          ref="statusBox"
          class="tb-status-m"
          @keydown.esc.stop="statusOpen = false"
        >
          <button
            type="button"
            class="tb-status-m__button"
            :class="`tb-status--${status.tone}`"
            :aria-expanded="statusOpen"
            :aria-controls="`${uid}-status`"
            :aria-label="status.text"
            @click="statusOpen = !statusOpen"
          >
            <span
              class="tb-status__dot"
              aria-hidden="true"
            />
          </button>
          <p
            v-if="statusOpen"
            :id="`${uid}-status`"
            class="tb-popover tb-status-m__hint"
          >
            {{ status.text }}
          </p>
        </div>
        <span
          class="ed-visually-hidden"
          role="status"
        >{{ announcement }}</span>
        <AdminButton
          v-if="status.tone === 'error'"
          variant="link"
          size="sm"
          @click="session.save()"
        >
          {{ t('cms.editor.status.retry') }}
        </AdminButton>

        <div
          v-if="engine.issues.value.length > 0"
          ref="issuesBox"
          class="issues"
          @keydown.esc.stop="issuesOpen = false"
        >
          <button
            type="button"
            class="tb-issues"
            :aria-expanded="issuesOpen"
            :aria-controls="`${uid}-issues`"
            :aria-label="issuesLabel"
            @click="issuesOpen = !issuesOpen"
          >
            <Icon
              name="lucide:circle-alert"
              aria-hidden="true"
            />
            <span class="tb-issues__text">{{ issuesLabel }}</span>
            <span
              class="tb-issues__count"
              aria-hidden="true"
            >{{ engine.issues.value.length }}</span>
          </button>
          <ul
            v-if="issuesOpen"
            :id="`${uid}-issues`"
            class="tb-popover issues__list"
          >
            <li
              v-for="issue in engine.issues.value"
              :key="`${issue.fieldId}-${issue.kind}`"
            >
              <button
                type="button"
                class="pages__item"
                @click="goToIssue(issue.fieldId)"
              >
                {{ issueText(issue) }}
              </button>
            </li>
          </ul>
        </div>
      </div>
    </div>

    <div class="toolbar__end">
      <!-- Secondary actions: in the row on wider screens, behind «⋯» on a phone, where Save and
           Publish would not fit next to them. -->
      <div
        ref="moreBox"
        class="tb-more"
        :class="{ 'tb-more--open': moreOpen }"
        @keydown.esc="closeMore"
      >
        <AdminButton
          variant="secondary"
          size="md"
          icon-only
          class="tb-more__toggle"
          :title="t('cms.editor.toolbar.more')"
          :aria-label="t('cms.editor.toolbar.more')"
          :aria-expanded="moreOpen"
          :aria-controls="`${uid}-more`"
          @click="toggleMore"
        >
          <Icon
            name="lucide:ellipsis"
            aria-hidden="true"
          />
        </AdminButton>
        <div
          :id="`${uid}-more`"
          class="tb-more__list"
          @click="onMoreClick"
        >
          <!-- Deleting is for an entry that is not on the site: with one on the site the button is
               there but off, and the tooltip says why. -->
          <span
            v-if="entry && can('pages.publish')"
            class="tb-delete-wrap"
            :title="engine.removable.value ? t('cms.editor.remove.label') : t('cms.editor.remove.unavailable')"
          >
            <AdminButton
              variant="secondary"
              size="md"
              class="tb-delete tb-square"
              :disabled="!engine.removable.value"
              :loading="engine.removing.value"
              data-test="entry-delete"
              @click="removeEntry"
            >
              <template #leading>
                <Icon
                  name="lucide:trash-2"
                  aria-hidden="true"
                />
              </template>
              <span class="tb-more-text">{{ t('cms.editor.remove.label') }}</span>
            </AdminButton>
          </span>
          <AdminButton
            variant="secondary"
            size="md"
            class="tb-square"
            :disabled="unbound || engine.status.value !== 'ready'"
            :title="t('cms.editor.toolbar.history')"
            data-history-toggle
            @click="session.historyOpen.value = true"
          >
            <template #leading>
              <Icon
                name="lucide:history"
                aria-hidden="true"
              />
            </template>
            <span class="tb-more-text">{{ t('cms.editor.toolbar.history') }}</span>
          </AdminButton>
          <AdminButton
            variant="secondary"
            size="md"
            class="tb-toggle tb-square"
            :aria-pressed="view.highlight.value"
            :title="`${t('cms.editor.toolbar.highlight')} (Alt)`"
            @click="view.highlight.value = !view.highlight.value"
          >
            <template #leading>
              <Icon
                :name="view.highlight.value ? 'lucide:scan-eye' : 'lucide:scan'"
                aria-hidden="true"
              />
            </template>
            <span class="tb-more-text">{{ t('cms.editor.toolbar.highlight') }}</span>
          </AdminButton>
          <AdminButton
            variant="secondary"
            size="md"
            class="tb-square-narrow"
            data-preview-enter
            @click="togglePreview"
          >
            <template #leading>
              <Icon
                name="lucide:eye"
                aria-hidden="true"
              />
            </template>
            <span class="tb-label">{{ t('cms.editor.toolbar.preview') }}</span>
          </AdminButton>
          <AdminButton
            v-if="engine.dirty.value && !engine.readOnly.value"
            variant="ghost"
            size="md"
            class="tb-square"
            :title="t('cms.editor.discard.title')"
            @click="discard"
          >
            <template #leading>
              <Icon
                name="lucide:rotate-ccw"
                aria-hidden="true"
              />
            </template>
            <span class="tb-more-text">{{ t('cms.editor.discard.title') }}</span>
          </AdminButton>
        </div>
      </div>
      <AdminButton
        :variant="canPublish ? 'secondary' : 'primary'"
        size="md"
        :disabled="disabled || !engine.dirty.value || engine.saveStatus.value === 'saving'"
        :loading="engine.saveStatus.value === 'saving'"
        :title="`${t('cms.editor.toolbar.save')} (${mod}S)`"
        @click="session.save()"
      >
        <span class="tb-save-full">{{ t('cms.editor.toolbar.save') }}</span>
        <span class="tb-save-short">{{ t('cms.editor.toolbar.saveShort') }}</span>
      </AdminButton>
      <!-- On the site with nothing newer to publish: the action is taking it off the site. -->
      <AdminButton
        v-if="canPublish && entry && engine.canTakeOff.value"
        variant="secondary"
        size="md"
        class="tb-take-off"
        :loading="engine.takingOff.value"
        data-test="entry-take-off"
        @click="takeOffEntry"
      >
        {{ t('cms.pages.type.archive') }}
      </AdminButton>
      <AdminButton
        v-else-if="canPublish"
        variant="primary"
        size="md"
        :disabled="publishDisabled"
        :loading="engine.publishing.value"
        @click="session.publish()"
      >
        {{ t('cms.editor.toolbar.publish') }}
      </AdminButton>
      <span
        v-else-if="awaiting"
        class="tb-awaiting"
        tabindex="0"
        data-test="awaiting-admin"
      >
        <Icon
          name="lucide:clock"
          aria-hidden="true"
        />
        <span class="tb-label">{{ t('cms.editor.awaitingAdmin.label') }}</span>
        <span class="tb-awaiting__hint">{{ t('cms.editor.awaitingAdmin.hint') }}</span>
      </span>
    </div>
  </header>
</template>

<style scoped>
.tb-delete:not(:disabled) {
  border-color: color-mix(in srgb, var(--cms-destructive) 45%, var(--cms-border));
  background: var(--cms-destructive-subtle);
  color: var(--cms-destructive-text);
}

.tb-delete:hover:not(:disabled),
.tb-delete:focus-visible {
  border-color: var(--cms-destructive);
  background: color-mix(in srgb, var(--cms-destructive) 12%, var(--cms-card));
  color: var(--cms-destructive-text);
}

.tb-delete-wrap {
  display: inline-flex;
}

.toolbar {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--cms-space-4);
  min-height: var(--cms-edit-bar);
  padding: var(--cms-space-2) var(--cms-space-5);
  padding-inline: max(var(--cms-space-5), env(safe-area-inset-left)) max(var(--cms-space-5), env(safe-area-inset-right));
  background: var(--cms-card);
  border-bottom: var(--cms-border-width) solid var(--cms-border);
}

.toolbar__start,
.toolbar__end,
.toolbar__center,
.tb-group {
  display: flex;
  align-items: center;
  gap: var(--cms-space-2);
  min-width: 0;
}

.toolbar__center {
  justify-content: center;
  gap: var(--cms-space-3);
}

.tb-divider {
  width: 1px;
  height: 20px;
  background: var(--cms-border);
}

.tb-toggle[aria-pressed="true"] {
  border-color: var(--cms-primary);
  background: var(--cms-primary-subtle);
  color: var(--cms-primary);
}

.pages,
.issues {
  position: relative;
  min-width: 0;
}

.tb-page,
.tb-issues,
.pages__item {
  font: inherit;
  cursor: pointer;
}

.tb-page {
  display: inline-flex;
  align-items: center;
  gap: var(--cms-space-2);
  max-width: min(260px, 100%);
  height: var(--cms-control-md);
  padding: 0 var(--cms-space-3);
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-sm);
  background: var(--cms-surface-secondary);
  color: var(--cms-foreground);
  font-size: var(--cms-type-label-large-size);
}

.tb-page:hover {
  background: var(--cms-surface-hover);
}

.tb-page__title {
  min-width: 0;
  overflow: hidden;
  font-weight: var(--cms-type-label-large-weight);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tb-page__icon,
.tb-page__chevron {
  flex: none;
  color: var(--cms-text-secondary);
}

.tb-popover {
  position: absolute;
  top: calc(100% + var(--cms-space-1));
  left: 0;
  z-index: 2;
  min-width: 260px;
  max-height: 60vh;
  margin: 0;
  padding: var(--cms-space-1);
  overflow-y: auto;
  overscroll-behavior: contain;
  list-style: none;
  background: var(--cms-card);
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-lg);
  box-shadow: var(--cms-shadow-overlay);
}

.pages__item {
  display: flex;
  justify-content: space-between;
  gap: var(--cms-space-4);
  width: 100%;
  min-height: var(--cms-control-lg);
  padding: var(--cms-space-2) var(--cms-space-3);
  border: 0;
  border-radius: var(--cms-radius-sm);
  background: transparent;
  color: var(--cms-foreground);
  text-align: left;
}

.pages__item:hover {
  background: var(--cms-surface-hover);
}

.pages__item[aria-current="page"] {
  background: var(--cms-surface-selected);
  color: var(--cms-primary);
}

.pages__path {
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
}

.tb-page:focus-visible,
.tb-issues:focus-visible,
.pages__item:focus-visible {
  outline: none;
  box-shadow: var(--cms-focus-ring);
}

.tb-status {
  display: inline-flex;
  align-items: center;
  gap: var(--cms-space-2);
  min-width: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-size);
  white-space: nowrap;
}

.tb-closed {
  position: relative;
  display: inline-flex;
  flex: none;
}

.tb-closed__button {
  display: inline-flex;
  align-items: center;
  gap: var(--cms-space-1);
  height: var(--cms-control-md);
  padding: 0 var(--cms-space-2);
  border: var(--cms-border-width) solid var(--cms-warning-border, var(--cms-warning));
  border-radius: var(--cms-radius-sm);
  background: var(--cms-warning-subtle);
  color: var(--cms-warning);
  font: inherit;
  font-size: var(--cms-type-body-small-size);
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}

.tb-closed__button:focus-visible {
  outline: 2px solid var(--cms-ring);
  outline-offset: 2px;
}

.tb-closed__hint {
  inset-inline-start: 0;
  width: max-content;
  min-width: 0;
  max-width: 16rem;
  margin: 0;
  padding: var(--cms-space-2) var(--cms-space-3);
  font-size: var(--cms-type-body-small-size);
  white-space: normal;
}

.tb-awaiting {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: var(--cms-space-1);
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
  white-space: nowrap;
}

.tb-awaiting:focus-visible {
  outline: 2px solid var(--cms-ring);
  outline-offset: 2px;
  border-radius: var(--cms-radius-sm);
}

/* Who publishes: read by assistive technology always, shown on hover, focus and a tap. */
.tb-awaiting__hint {
  position: absolute;
  inset-block-start: calc(100% + 6px);
  inset-inline-end: 0;
  z-index: 5;
  width: max-content;
  max-width: 18rem;
  padding: 3px var(--cms-space-2);
  border-radius: var(--cms-radius-sm);
  background: var(--cms-neutral-900);
  color: var(--cms-neutral-0);
  font-size: var(--cms-type-helper-size);
  line-height: var(--cms-type-helper-line);
  white-space: normal;
  pointer-events: none;
  clip-path: inset(50%);
  opacity: 0;
}

/* :focus, not :focus-visible: a tap on a touch screen focuses it without a visible focus. */
.tb-awaiting:hover .tb-awaiting__hint,
.tb-awaiting:focus .tb-awaiting__hint {
  clip-path: none;
  opacity: 1;
}

.tb-status__text {
  overflow: hidden;
  text-overflow: ellipsis;
}

.tb-status-m {
  display: none;
}

.tb-status-m__button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--cms-control-sm);
  height: var(--cms-control-md);
  padding: 0;
  border: 0;
  border-radius: var(--cms-radius-sm);
  background: transparent;
  cursor: pointer;
}

.tb-status-m__button:focus-visible {
  outline: none;
  box-shadow: var(--cms-focus-ring);
}

.tb-status-m__button .tb-status__dot {
  width: 10px;
  height: 10px;
}

.tb-status-m__hint {
  margin: 0;
  padding: var(--cms-space-2) var(--cms-space-3);
  font-size: var(--cms-type-body-small-size);
}

.tb-status__dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: var(--cms-radius-full);
  background: var(--cms-neutral-400);
}

.tb-status--warning .tb-status__dot { background: var(--cms-warning-solid); }
.tb-status--info .tb-status__dot { background: var(--cms-primary); }
.tb-status--success .tb-status__dot { background: var(--cms-success); }
.tb-status--error { color: var(--cms-destructive-text); }
.tb-status--error .tb-status__dot { background: var(--cms-destructive); }

.tb-issues {
  display: inline-flex;
  align-items: center;
  gap: var(--cms-space-1);
  min-height: var(--cms-control-sm);
  padding: 0 var(--cms-space-2);
  border: var(--cms-border-width) solid var(--cms-destructive-border);
  border-radius: var(--cms-radius-sm);
  background: var(--cms-destructive-subtle);
  color: var(--cms-destructive-text);
  font-size: var(--cms-type-body-small-size);
  white-space: nowrap;
}

.issues__list {
  left: auto;
  right: 0;
  min-width: 300px;
}

.tb-kbd {
  padding: 0 var(--cms-space-1);
  border: var(--cms-border-width) solid currentColor;
  border-radius: var(--cms-radius-sm);
  font: inherit;
  font-size: var(--cms-type-caption-size);
  opacity: 0.8;
}

.preview-pill {
  position: fixed;
  bottom: max(var(--cms-space-6), env(safe-area-inset-bottom));
  left: 50%;
  z-index: var(--cms-edit-z-pill);
  display: flex;
  align-items: center;
  gap: var(--cms-space-3);
  padding: var(--cms-space-2) var(--cms-space-2) var(--cms-space-2) var(--cms-space-4);
  border-radius: var(--cms-radius-full);
  background: var(--cms-neutral-900);
  color: var(--cms-neutral-0);
  box-shadow: var(--cms-shadow-overlay);
  transform: translateX(-50%);
}

.preview-pill__label {
  display: inline-flex;
  align-items: center;
  gap: var(--cms-space-2);
  font-weight: var(--cms-type-label-weight);
}

.preview-pill__exit {
  border-radius: var(--cms-radius-full);
}

.tb-state {
  display: flex;
  align-items: center;
  gap: var(--cms-space-3);
  min-width: 0;
}

/* In one row only the page title, the state text and the issues label give way. */
.tb-group,
.tb-locales {
  flex: none;
}

.tb-issues {
  max-width: 100%;
}

.tb-issues__text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Icon buttons whose name is text for assistive technology (and for the phone menu). */
.tb-square {
  width: var(--cms-control-md);
  gap: 0;
  padding-inline: 0;
}

.tb-save-short,
.tb-issues__count {
  display: none;
}

.tb-more-text {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

/* In the row the menu has no box of its own: its actions are items of the bar. */
.tb-more,
.tb-more__list {
  display: contents;
}

.tb-more__toggle {
  display: none;
}

/* Labels leave the screen, not the accessibility tree. */
@media (max-width: 1100px) {
  .tb-label {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .tb-square-narrow {
    width: var(--cms-control-md);
    gap: 0;
    padding-inline: 0;
  }
}

/*
 * Two rows below 1440 px: one row there would cut the page title and the state
 * to a letter or two (Ukrainian labels, an entry with unsaved changes): where you are on top — exit, the closed-site mark, undo, page,
 * language; what to do below — the state of the work, then the actions.
 */
@media (max-width: 1439px) {
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    column-gap: var(--cms-space-2);
    row-gap: 0;
  }

  /* The line break between the rows; its height is the gap between them. */
  .toolbar::after {
    content: "";
    order: 5;
    flex-basis: 100%;
    height: var(--cms-space-2);
  }

  .toolbar__center {
    display: contents;
  }

  .toolbar__start { order: 1; }
  .tb-group { order: 2; }
  .tb-divider { display: none; }

  .pages {
    order: 3;
    flex: 1 1 0;
  }

  .tb-page {
    max-width: 100%;
  }

  .tb-locales { order: 4; }

  .tb-state {
    order: 6;
    flex: 1 1 0;
  }

  /* The state text takes what is left and never pushes the actions to a third row. */
  .tb-status {
    flex: 1 1 auto;
  }

  .tb-status__text {
    flex: 1 1 auto;
    width: 0;
  }

  .toolbar__end {
    order: 7;
    flex: none;
    margin-inline-start: auto;
  }
}

/* A phone: the closed-site mark is an icon (a tap explains it), secondary actions go behind «⋯», Save is short. */
@media (max-width: 560px) {
  .toolbar {
    position: relative;
    column-gap: 6px;
    padding-inline: max(var(--cms-space-3), env(safe-area-inset-left)) max(var(--cms-space-3), env(safe-area-inset-right));
  }

  .toolbar__start,
  .toolbar__end,
  .tb-group {
    gap: 6px;
  }

  .tb-closed__text,
  .tb-status__text,
  .tb-issues__text,
  .tb-save-full {
    display: none;
  }

  .tb-issues__count,
  .tb-save-short {
    display: inline;
  }

  .tb-closed__button {
    justify-content: center;
    width: var(--cms-control-md);
    padding: 0;
  }

  .tb-issues {
    min-height: var(--cms-control-md);
  }

  /* The state is a dot with an explanation on tap (.tb-status-m). */
  .tb-status {
    display: none;
  }

  .tb-status-m {
    display: inline-flex;
  }

  /* The page title takes the room of the decorative globe. */
  .tb-page {
    padding-inline: var(--cms-space-2);
  }

  .tb-page__icon {
    display: none;
  }

  /* Popovers open under the whole bar, not off the edge of a narrow screen. */
  .tb-closed,
  .tb-status-m,
  .pages,
  .issues,
  .tb-locales {
    position: static;
  }

  .tb-popover,
  .tb-locales :deep(.locales__list) {
    inset-inline: var(--cms-space-3);
    min-width: 0;
  }

  .tb-closed__hint {
    width: auto;
    max-width: none;
  }

  .tb-more {
    display: block;
  }

  .tb-more__toggle {
    display: inline-flex;
  }

  .tb-more__list {
    display: none;
  }

  .tb-more--open .tb-more__list {
    position: absolute;
    top: calc(100% + var(--cms-space-1));
    inset-inline: var(--cms-space-3);
    z-index: 2;
    display: flex;
    flex-direction: column;
    padding: var(--cms-space-1);
    background: var(--cms-card);
    border: var(--cms-border-width) solid var(--cms-border);
    border-radius: var(--cms-radius-lg);
    box-shadow: var(--cms-shadow-overlay);
  }

  .tb-more--open .tb-delete-wrap {
    display: flex;
  }

  .tb-more--open .tb-more__list .admin-button {
    justify-content: flex-start;
    width: 100%;
    height: 44px;
    gap: var(--cms-space-2);
    padding-inline: var(--cms-space-3);
    border-color: transparent;
    background: transparent;
  }

  .tb-more--open .tb-more__list .admin-button:hover:not(:disabled) {
    background: var(--cms-surface-hover);
  }

  .tb-more--open .tb-more-text,
  .tb-more--open .tb-label {
    position: static;
    width: auto;
    height: auto;
    overflow: visible;
    clip-path: none;
  }
}

/* The page title gives way on the narrowest phones; the button keeps its name from `title`. */
/* The narrowest phones: no room for a title; the globe names the button again, actions sit closer. */
@media (max-width: 359px) {
  .tb-page__title {
    display: none;
  }

  .tb-page__icon {
    display: inline-block;
  }

  .toolbar {
    column-gap: var(--cms-space-1);
  }

  .toolbar__end {
    gap: var(--cms-space-1);
  }

  .toolbar__end > .admin-button {
    padding-inline: var(--cms-space-3);
  }
}
</style>
