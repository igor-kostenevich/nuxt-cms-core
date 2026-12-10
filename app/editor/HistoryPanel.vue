<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef } from 'vue'
import { EDITOR_LAYER } from './host'
import { useAdminI18n } from '../admin/useAdminI18n'
import { adminErrorKey } from '../admin/error-key'
import { mergeVersions, pinnedVersion, restorePlan } from '../admin/history'
import type { CmsItemVersion } from '../data/repositories/items.repository'
import { useEditor } from './inject'
import { useEditorSession } from './session'
import { useEditorUi } from './ui'

// Publication history (Revisions), deliberately apart from Undo (MASTER_PLAN
// C-12). Since 020-1 every publication is one version of the item, every
// language at once (020-7): a row per version, with its languages, who and
// from where; revisions from before it (one language each) are "old history".
// Restore makes a version the drafts of the languages it holds.
const { t, locale } = useAdminI18n()
const { engine } = useEditor()
const session = useEditorSession()
const ui = useEditorUi()
// Restore replaces the drafts of every language of the item: owner / admin only (020-1, server-checked).
const { can } = usePermissions()

const drawer = useTemplateRef<HTMLElement>('drawer')
const versions = shallowRef<CmsItemVersion[]>([])
const total = ref(0)
const loading = ref(true)
const loadingMore = ref(false)
const error = ref('')

// A publication opened from Activity (`?history=<revision>`): its row, found by
// the server even when it is older than the first page; shown apart only while
// the list does not hold it (after "Show more" it is in the list, once).
const target = session.historyTarget.value
const targetRow = shallowRef<CmsItemVersion | null>(null)
const targetMissing = ref(false)
const targetError = ref('')
const pinned = computed(() => pinnedVersion(versions.value, targetRow.value))

function isTarget(version: CmsItemVersion) {
  return Boolean(targetRow.value && version.revision === targetRow.value.revision)
}

async function findTarget() {
  if (!target) {
    return
  }

  try {
    targetRow.value = await engine.versionOf(target)
    targetMissing.value = targetRow.value === null
  } catch (cause) {
    targetError.value = t(adminErrorKey(cause))
  }
}

onMounted(async () => {
  await nextTick()
  drawer.value?.querySelector<HTMLElement>('h2')?.focus()

  try {
    const [page] = await Promise.all([engine.listVersions(null), findTarget()])
    versions.value = page.versions
    total.value = page.total
  } catch (cause) {
    error.value = t(adminErrorKey(cause))
  } finally {
    loading.value = false
  }

  await nextTick()
  drawer.value?.querySelector<HTMLElement>('[data-history-target]')?.scrollIntoView({ block: 'nearest' })
})

async function showMore() {
  const last = versions.value.at(-1)

  if (!last || loadingMore.value) {
    return
  }

  loadingMore.value = true

  try {
    const page = await engine.listVersions(last)
    versions.value = mergeVersions(versions.value, page.versions)
    total.value = page.total
  } catch (cause) {
    ui.toast(t(adminErrorKey(cause)), { tone: 'error' })
  } finally {
    loadingMore.value = false
  }
}

// Focus goes back to the History button the drawer was opened from.
onBeforeUnmount(() => {
  document.querySelector<HTMLElement>('[data-history-toggle]')?.focus()
})

function format(at: string) {
  return new Date(at).toLocaleString(locale.value, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function languages(codes: readonly string[]) {
  return codes.map(code => session.languageName(code)).join(', ')
}

/** The line under the date: languages, who, from where (a source only when the Activity event says it). */
function meta(version: CmsItemVersion) {
  const parts = [version.legacy ? t('cms.editor.history.legacy', { language: languages(version.locales) }) : languages(version.locales)]

  if (version.author) {
    parts.push(version.author)
  }

  if (version.source === 'csv' || version.source === 'texts') {
    parts.push(t(`cms.editor.history.source.${version.source}`))
  }

  return parts.join(' · ')
}

/** The newest row, when it is not on the site (an entry taken off): its last publication. */
function lastPublication(version: CmsItemVersion, index: number) {
  return index === 0 && !version.current && !versions.value.some(item => item.current)
}

async function restore(version: CmsItemVersion) {
  // What the server has now (020-1): the question says which languages the
  // version restores, whose drafts it replaces, which drafts stay and which
  // languages of it were deleted (020-7); Restore is confirmed with exactly this state.
  let preview: Awaited<ReturnType<typeof engine.previewItem>>

  try {
    preview = await engine.previewItem()
  } catch (cause) {
    ui.toast(t(adminErrorKey(cause)), { tone: 'error' })
    return
  }

  if (!preview.marker) {
    ui.toast(t('cms.errors.notFound'), { tone: 'error' })
    return
  }

  const plan = restorePlan(version, preview)

  // Every language of it was deleted: nothing to restore, and no question that would end in a "success".
  if (plan.restored.length === 0) {
    ui.toast(t('cms.editor.history.nothingToRestore', { languages: languages(plan.skipped) }), { tone: 'error' })
    return
  }

  // One fact a line; what is lost (other drafts, unsaved changes here) in the warning, only when there is any.
  const lines = [
    t('cms.editor.history.plan.restored', { languages: languages(plan.restored) }),
    plan.untouched.length > 0 ? t('cms.editor.history.plan.untouched', { languages: languages(plan.untouched) }) : '',
    plan.skipped.length > 0 ? t('cms.editor.history.plan.skipped', { languages: languages(plan.skipped) }) : '',
  ].filter(Boolean)
  const warnings = [
    plan.replaced.length > 0 ? t('cms.editor.history.plan.replaced', { languages: languages(plan.replaced) }) : '',
    engine.dirty.value ? t('cms.editor.history.unsavedLost') : '',
  ].filter(Boolean)

  const choice = await ui.confirm({
    title: t('cms.editor.history.restoreTitle'),
    body: t('cms.editor.history.restoreBody'),
    lines,
    notice: warnings.length > 0 ? warnings.join(' ') : undefined,
    confirm: t('cms.editor.history.restoreToDraft'),
    cancel: t('cms.editor.leave.cancel'),
  })

  if (choice !== 'confirm') {
    return
  }

  try {
    if (await engine.restore(version.revision, { marker: preview.marker, replaceDrafts: plan.replaced.length > 0 })) {
      ui.toast(t('cms.editor.history.restored'), { tone: 'success' })
      close()
    } else {
      ui.toast(t('cms.errors.lockLost'), { tone: 'error' })
    }
  } catch (cause) {
    ui.toast(t(adminErrorKey(cause)), { tone: 'error' })
  }
}

async function resetPage() {
  const choice = await ui.confirm({
    title: t('cms.editor.history.resetTitle'),
    body: t('cms.editor.history.resetBody'),
    confirm: t('cms.editor.history.reset'),
    cancel: t('cms.editor.leave.cancel'),
    destructive: true,
  })

  if (choice === 'confirm') {
    engine.resetAll()
    close()
  }
}

function close() {
  session.historyOpen.value = false
  session.historyTarget.value = null
}

// Teleported into the host's layer: <body>, or the dialog of a modal host.
const layer = inject(EDITOR_LAYER, 'body')
</script>

<template>
  <Teleport :to="layer">
    <aside
      ref="drawer"
      class="cms-admin cms-editor-ui ed-drawer"
      :lang="locale"
      aria-labelledby="cms-history-title"
      @keydown.esc.stop="close"
    >
      <header class="ed-drawer__header">
        <h2
          id="cms-history-title"
          class="ed-drawer__title"
          tabindex="-1"
        >
          {{ t('cms.editor.history.title') }}
        </h2>
        <AdminButton
          variant="ghost"
          size="sm"
          icon-only
          :aria-label="t('cms.editor.history.close')"
          @click="close"
        >
          <Icon
            name="lucide:x"
            aria-hidden="true"
          />
        </AdminButton>
      </header>
      <p class="ed-hint ed-drawer__hint">
        {{ t('cms.editor.history.hint') }}
      </p>
      <!-- An editor sees the versions but does not restore them (020-1, server-checked): said once (020-4). -->
      <p
        v-if="!engine.readOnly.value && !can('pages.publish')"
        class="ed-hint ed-drawer__hint"
        data-test="history-restore-admin"
      >
        {{ t('cms.editor.history.restoreAdminOnly') }}
      </p>

      <p
        v-if="loading"
        class="ed-drawer__empty"
        role="status"
      >
        {{ t('cms.editor.status.loading') }}
      </p>
      <p
        v-else-if="error"
        class="ed-drawer__empty ed-hint--error"
        role="alert"
      >
        {{ error }}
      </p>
      <p
        v-else-if="versions.length === 0 && !pinned"
        class="ed-drawer__empty"
      >
        {{ t('cms.editor.history.empty') }}
      </p>
      <template v-else>
        <p
          v-if="targetMissing || targetError"
          class="ed-hint ed-drawer__hint"
          :class="{ 'ed-hint--error': targetError }"
          role="status"
        >
          {{ targetError || t('cms.editor.history.targetMissing') }}
        </p>

        <ol
          v-if="pinned"
          class="ed-revisions ed-revisions--older"
          :aria-label="t('cms.editor.history.fromActivity')"
        >
          <li
            class="ed-revisions__item ed-revisions__item--target"
            :class="{ 'ed-revisions__item--current': pinned.current }"
            data-history-target
          >
            <span
              class="ed-revisions__dot"
              aria-hidden="true"
            />
            <span class="ed-revisions__when">
              {{ format(pinned.createdAt) }}
              <span class="ed-revisions__note">{{ meta(pinned) }}</span>
              <span class="ed-revisions__note">{{ t('cms.editor.history.fromActivity') }}</span>
            </span>
            <span class="ed-revisions__side">
              <span
                v-if="pinned.current"
                class="ed-badge"
              >{{ t('cms.editor.history.current') }}</span>
              <AdminButton
                v-else-if="!engine.readOnly.value && can('pages.publish')"
                variant="secondary"
                size="xs"
                :aria-label="t('cms.editor.history.restoreVersion', { date: format(pinned.createdAt) })"
                @click="restore(pinned)"
              >
                {{ t('cms.editor.history.restore') }}
              </AdminButton>
            </span>
          </li>
        </ol>

        <ol class="ed-revisions">
          <li
            v-for="(version, index) in versions"
            :key="version.revision"
            class="ed-revisions__item"
            :class="{ 'ed-revisions__item--target': isTarget(version), 'ed-revisions__item--current': version.current }"
            :data-history-target="isTarget(version) ? '' : undefined"
            :aria-current="isTarget(version) ? 'true' : undefined"
          >
            <span
              class="ed-revisions__dot"
              aria-hidden="true"
            />
            <span class="ed-revisions__when">
              {{ format(version.createdAt) }}
              <span class="ed-revisions__note">{{ meta(version) }}</span>
            </span>
            <span class="ed-revisions__side">
              <span
                v-if="version.current"
                class="ed-badge"
              >{{ t('cms.editor.history.current') }}</span>
              <span
                v-else-if="lastPublication(version, index)"
                class="ed-badge ed-badge--muted"
              >{{ t('cms.editor.history.lastPublication') }}</span>
              <AdminButton
                v-if="!version.current && !engine.readOnly.value && can('pages.publish')"
                variant="secondary"
                size="xs"
                :aria-label="t('cms.editor.history.restoreVersion', { date: format(version.createdAt) })"
                @click="restore(version)"
              >
                {{ t('cms.editor.history.restore') }}
              </AdminButton>
            </span>
          </li>
        </ol>

        <AdminButton
          v-if="versions.length < total"
          variant="ghost"
          size="sm"
          class="ed-revisions__more"
          :loading="loadingMore"
          @click="showMore"
        >
          {{ t('cms.editor.history.more', { shown: versions.length, total }) }}
        </AdminButton>
      </template>

      <footer
        v-if="!engine.readOnly.value && engine.hasUnpublished.value"
        class="ed-drawer__footer"
      >
        <AdminButton
          variant="ghost"
          size="sm"
          @click="resetPage"
        >
          <template #leading>
            <Icon
              name="lucide:rotate-ccw"
              aria-hidden="true"
            />
          </template>
          {{ t('cms.editor.history.reset') }}
        </AdminButton>
      </footer>
    </aside>
  </Teleport>
</template>

<style scoped>
</style>
