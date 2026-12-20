<script setup lang="ts">
import { onClickOutside } from '@vueuse/core'
import { cmsContent } from '#cms/content'
import { contentLabel } from '../../admin/content-label'
import { adminErrorKey } from '../../admin/error-key'
import { ReadinessChangedError, type ReadinessSummary } from '../../admin/language-readiness'
import { formatCount, humanize } from '../../admin/texts-rows'
import { canSeeLanguages, displayName, languageInput } from '../../admin/languages'
import { useAdminI18n } from '../../admin/useAdminI18n'
import { useAdminLanguages } from '../../admin/useAdminLanguages'
import { useAdminToast } from '../../admin/useAdminToast'
import { CmsDataError } from '../../data/errors'
import type { CmsReadinessDocument } from '../../data/repositories/languages.repository'
import type { CmsLanguage } from '../../types/languages'

definePageMeta({
  // The Client Project's layouts frame the site, not the admin.
  layout: false,
  middleware: ['cms-auth'],
})

// System → Languages (010; its own section since 024, C-139): one list and one "Add language" button. Every
// action applies at once (one database call, then the list reloads), so there
// is nothing to save. Rare actions (move, delete) sit in the row menu;
// explanations are tooltips or appear where they matter (the confirmation,
// the message after adding). The site is multilingual as soon as two
// languages are active (C-81). Deleting a language deletes its translations
// and asks first. The default language is the language of the original and
// never changes (C-87).
const { t, locale: adminLocale } = useAdminI18n()
const { can } = usePermissions()
const {
  languages,
  bootstrapping,
  error: loadError,
  ready,
  add,
  setActive,
  moveTo,
  remove,
  readiness: readReadiness,
} = useAdminLanguages()

await ready

const canManage = computed(() => can('languages.manage'))
// The owner manages, an admin sees the list and its readiness, an editor gets an explanation (024).
const allowed = computed(() => canSeeLanguages(can))
const toasts = useAdminToast()
/** The action in flight; one at a time. Only its own control shows it. */
const busy = ref<string | null>(null)

/**
 * Runs one action and reports its outcome in a toast, so the list never
 * shifts under the pointer. A click during another action is ignored rather
 * than every control being disabled (that made the whole list flicker).
 * `conflict` means something specific per action (a language that exists, a
 * page open in Edit Mode), so the caller names it.
 */
async function run(key: string, action: () => Promise<unknown>, success: string, conflict?: string): Promise<unknown> {
  if (busy.value !== null) {
    return null
  }

  busy.value = key

  try {
    await action()
    toasts.toast(success, { tone: 'success' })
    return null
  } catch (cause) {
    const message = conflict && cause instanceof CmsDataError && cause.code === 'conflict'
      ? conflict
      : t(adminErrorKey(cause))
    toasts.toast(message, { tone: 'error' })
    return cause
  } finally {
    busy.value = null
  }
}

/** The name in the admin language, when it differs from the native one. */
function secondaryName(language: CmsLanguage) {
  const name = displayName(language.code, adminLocale.value) ?? language.name
  return name === language.nativeName ? '' : name
}

// ── Add ───────────────────────────────────────────────────────────────

const addOpen = ref(false)
const addBox = useTemplateRef<HTMLElement>('addBox')
const taken = computed(() => languages.value.map(language => language.code))

onClickOutside(addBox, () => {
  addOpen.value = false
})

function closeAdd() {
  addOpen.value = false
  addBox.value?.querySelector<HTMLElement>('.lang-add__trigger')?.focus()
}

async function addLanguage(code: string) {
  const input = languageInput(code)
  closeAdd()
  await run(
    'add',
    () => add(input),
    t('cms.settings.languages.added', { name: input.nativeName }),
    t('cms.settings.languages.exists'),
  )
}

// ── Row actions ───────────────────────────────────────────────────────

// The switch moves at once; the list catches up when the call returns, and
// goes back to the stored state if it fails.
const pendingActive = reactive<Record<string, boolean>>({})

function isActive(language: CmsLanguage) {
  return pendingActive[language.code] ?? language.active
}

async function toggle(language: CmsLanguage, next: boolean) {
  if (busy.value !== null) {
    return
  }

  pendingActive[language.code] = next

  // A hidden language goes live complete (020-5): checked again first (the
  // memo is warm, so it is quick); the server checks once more under its locks.
  if (next && !language.isDefault) {
    busy.value = `active:${language.code}`
    const summary = await checkReadiness(language.code)
    busy.value = null

    if (!summary?.ready) {
      Reflect.deleteProperty(pendingActive, language.code)
      toasts.toast(t('cms.settings.languages.readiness.notReadyToast', { name: language.nativeName }), { tone: 'error' })
      return
    }
  }

  const failure = await run(
    `active:${language.code}`,
    () => setActive(language.code, next),
    t(next ? 'cms.settings.languages.enabled' : 'cms.settings.languages.disabled', { name: language.nativeName }),
  )
  Reflect.deleteProperty(pendingActive, language.code)

  // Refused as incomplete: something changed between the check and the
  // activation. The row shows the new state.
  if (next && failure instanceof CmsDataError && failure.code === 'incomplete') {
    void checkReadiness(language.code)
  }
}

// ── Readiness of hidden languages (020-5) ─────────────────────────────

// A hidden language is one being translated. Whether the site could show it
// is what is *published* in it (drafts do not go live with it): checked
// automatically, a language after another, a slice of documents per request.
// Owner and admin see it; only the owner activates.
type Readiness =
  | { status: 'checking', done: number, total: number }
  | { status: 'done', summary: ReadinessSummary }
  | { status: 'error', changed: boolean }

const canSeeReadiness = computed(() => allowed.value && (can('languages.manage') || can('pages.publish')))
const readinessOf = reactive<Record<string, Readiness>>({})
/** How many documents of the list are shown, per language ("Show more" adds a step). */
const listed = reactive<Record<string, number>>({})
const LIST_STEP = 50
let stopChecks: AbortController | null = null

async function checkReadiness(code: string): Promise<ReadinessSummary | null> {
  stopChecks ??= new AbortController()
  readinessOf[code] = { status: 'checking', done: 0, total: 0 }

  try {
    const summary = await readReadiness(code, {
      signal: stopChecks.signal,
      onProgress: (done, total) => {
        readinessOf[code] = { status: 'checking', done, total }
      },
    })
    readinessOf[code] = { status: 'done', summary }
    listed[code] = LIST_STEP
    return summary
  } catch (cause) {
    if (!(cause instanceof DOMException && cause.name === 'AbortError')) {
      readinessOf[code] = { status: 'error', changed: cause instanceof ReadinessChangedError }
    }

    return null
  }
}

const hiddenCodes = computed(() => languages.value.filter(language => !language.isDefault && !language.active).map(language => language.code))

/** Every hidden language not checked yet, one after another. */
async function checkHidden() {
  for (const code of hiddenCodes.value) {
    if (!readinessOf[code]) {
      await checkReadiness(code)
    }
  }
}

onMounted(() => {
  if (canSeeReadiness.value && !bootstrapping.value) {
    void checkHidden()
  }
})

// A language just added (hidden) or hidden again: checked too.
watch(hiddenCodes, () => {
  if (canSeeReadiness.value) {
    void checkHidden()
  }
})

onBeforeUnmount(() => stopChecks?.abort())

function checkingOf(code: string) {
  const state = readinessOf[code]
  return state?.status === 'checking' ? state : null
}

function failureOf(code: string) {
  const state = readinessOf[code]
  return state?.status === 'error' ? state : null
}

function summaryOf(code: string) {
  const state = readinessOf[code]
  return state?.status === 'done' ? state.summary : null
}

/** Translated on the site, of all that needs a translation, in percent (nothing to translate: complete). */
function share(summary: ReadinessSummary) {
  return summary.total === 0 ? 100 : Math.floor((summary.translated / summary.total) * 1000) / 10
}

function readyFor(language: CmsLanguage) {
  const state = readinessOf[language.code]
  return state?.status === 'done' && state.summary.ready
}

function switchTitle(language: CmsLanguage) {
  if (language.isDefault) {
    return t('cms.settings.languages.defaultCannotDisable')
  }

  if (isActive(language)) {
    return t('cms.settings.languages.disableTooltip')
  }

  return readyFor(language) ? t('cms.settings.languages.enableTooltip') : t('cms.settings.languages.readiness.switchBlocked')
}

const pageLabels = computed(() => new Map(cmsContent.pages.map(page => [page.key, contentLabel(page.label, adminLocale.value) || page.key])))
const typeLabels = computed(() => new Map(cmsContent.types.map(type => [type.key, contentLabel(type.label, adminLocale.value) || type.key])))

function documentName(document: CmsReadinessDocument) {
  if ('page' in document.target) {
    return pageLabels.value.get(document.target.page) ?? document.target.page
  }

  if ('texts' in document.target) {
    return humanize(document.target.texts)
  }

  return document.label || t('cms.texts.untitled')
}

function documentKind(document: CmsReadinessDocument) {
  return document.kind === 'page'
    ? t('cms.texts.kindPage')
    : document.kind === 'texts' ? t('cms.texts.siteTexts') : typeLabels.value.get(document.entryType ?? '') ?? document.entryType ?? ''
}

/** The document in Texts, in this language: its missing texts are translated (or saved to the site) there. */
function textsLink(document: CmsReadinessDocument, code: string) {
  const doc = 'page' in document.target
    ? `page:${document.target.page}`
    : 'texts' in document.target ? `texts:${document.target.texts}` : `entry:${document.target.type}:${document.target.entry}`
  return `/admin/texts?${new URLSearchParams({ doc, locale: code })}`
}

function move(language: CmsLanguage, index: number) {
  void run(`move:${language.code}`, () => moveTo(language.code, index), t('cms.settings.languages.reordered'))
}

function menuItems(language: CmsLanguage, index: number) {
  return [
    // A hidden language is one being translated: the shortest way to do it.
    ...(language.isDefault
      ? []
      : [{ key: 'translate', label: t('cms.settings.languages.translate'), icon: 'lucide:languages' }]),
    { key: 'up', label: t('cms.settings.languages.moveUpShort'), icon: 'lucide:arrow-up', disabled: index === 0 },
    {
      key: 'down',
      label: t('cms.settings.languages.moveDownShort'),
      icon: 'lucide:arrow-down',
      disabled: index === languages.value.length - 1,
    },
    // The default language cannot go: every other one is a translation of it.
    ...(language.isDefault
      ? []
      : [{ key: 'delete', label: t('cms.settings.languages.delete'), icon: 'lucide:trash-2', danger: true }]),
  ]
}

function onMenu(language: CmsLanguage, index: number, key: string) {
  if (key === 'delete') {
    pendingDelete.value = language
  } else if (key === 'translate') {
    void navigateTo(`/admin/edit/?locale=${encodeURIComponent(language.code)}`)
  } else {
    move(language, key === 'up' ? index - 1 : index + 1)
  }
}

const locked = computed(() => !canManage.value || bootstrapping.value)

// ── Drag to reorder ───────────────────────────────────────────────────

// A row is draggable only while its handle is held, so text in the row stays
// selectable. The handle also moves the row with Up / Down from the keyboard.
const armed = ref<string | null>(null)
const dragging = ref<string | null>(null)
const dropIndex = ref<number | null>(null)

function onDragStart(event: DragEvent, language: CmsLanguage) {
  dragging.value = language.code
  event.dataTransfer?.setData('text/plain', language.code)

  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
  }
}

function onDragOver(event: DragEvent, index: number) {
  if (!dragging.value) {
    return
  }

  event.preventDefault()
  dropIndex.value = index
}

function onDrop(index: number) {
  const language = languages.value.find(item => item.code === dragging.value)
  endDrag()

  if (language) {
    move(language, index)
  }
}

function endDrag() {
  armed.value = null
  dragging.value = null
  dropIndex.value = null
}

function onHandleKeydown(event: KeyboardEvent, language: CmsLanguage, index: number) {
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    event.preventDefault()

    // Not disabled while busy: a disabled button would drop the keyboard focus.
    if (busy.value === null) {
      move(language, event.key === 'ArrowUp' ? index - 1 : index + 1)
    }
  }
}

/** The handle stays focusable while an action runs; it only reorders when it may. */
const canReorder = computed(() => canManage.value && !bootstrapping.value && languages.value.length > 1)

// ── Delete ────────────────────────────────────────────────────────────

const pendingDelete = ref<CmsLanguage | null>(null)
const deleteOpen = computed({
  get: () => pendingDelete.value !== null,
  set: (open) => {
    if (!open) {
      pendingDelete.value = null
    }
  },
})

async function confirmDelete() {
  const language = pendingDelete.value

  if (!language) {
    return
  }

  pendingDelete.value = null
  await run(
    `delete:${language.code}`,
    () => remove(language.code),
    t('cms.settings.languages.deleted', { name: language.nativeName }),
    t('cms.settings.languages.pageOpen'),
  )
}

</script>

<template>
  <AdminShell :title="t('cms.shell.nav.languages')">
    <AdminAlert
      v-if="!allowed"
      tone="info"
      :title="t('cms.languages.noAccess')"
    />

    <AdminAlert
      v-else-if="loadError"
      tone="danger"
      :title="t(adminErrorKey(loadError))"
    />

    <template v-else>
      <div class="lang-bar">
        <AdminAlert
          v-if="!canManage"
          class="lang-bar__note"
          tone="info"
          :title="t('cms.settings.languages.ownerOnly')"
        />
        <div
          v-else
          ref="addBox"
          class="lang-add"
          @keydown.esc.stop.prevent="closeAdd"
        >
          <AdminButton
            class="lang-add__trigger"
            variant="primary"
            size="sm"
            aria-haspopup="dialog"
            :aria-expanded="addOpen"
            :loading="busy === 'add'"
            @click="addOpen = !addOpen"
          >
            <Icon
              name="lucide:plus"
              aria-hidden="true"
            />
            {{ t('cms.settings.languages.add') }}
          </AdminButton>
          <div
            v-if="addOpen"
            class="lang-add__popover"
            role="dialog"
            :aria-label="t('cms.settings.languages.add')"
          >
            <AdminLanguageCombobox
              :taken="taken"
              @pick="addLanguage"
            />
          </div>
        </div>
      </div>

      <section
        class="lang-card"
        :aria-label="t('cms.shell.nav.languages')"
      >
        <ul class="lang-list">
          <li
            v-for="(language, index) in languages"
            :key="language.code"
            class="lang-row"
            :class="{
              'lang-row--off': !isActive(language),
              'lang-row--dragging': dragging === language.code,
              'lang-row--drop': dropIndex === index && dragging !== language.code,
            }"
            :draggable="armed === language.code"
            @dragstart="onDragStart($event, language)"
            @dragover="onDragOver($event, index)"
            @drop.prevent="onDrop(index)"
            @dragend="endDrag"
          >
            <button
              type="button"
              class="lang-row__handle"
              :aria-label="t('cms.settings.languages.dragHandle', { name: language.nativeName })"
              :title="t('cms.settings.languages.dragHandle', { name: language.nativeName })"
              :disabled="!canReorder"
              @pointerdown="armed = busy === null ? language.code : null"
              @pointerup="armed = null"
              @keydown="onHandleKeydown($event, language, index)"
            >
              <Icon
                name="lucide:grip-vertical"
                aria-hidden="true"
              />
            </button>

            <span class="lang-row__names">
              <span
                class="lang-row__native"
                :lang="language.code"
              >{{ language.nativeName }}</span>
              <span
                v-if="secondaryName(language)"
                class="lang-row__secondary"
              >{{ secondaryName(language) }}</span>
            </span>

            <span
              v-if="language.isDefault"
              class="lang-row__badge lang-row__badge--default"
              :title="t('cms.settings.languages.defaultTooltip')"
            >
              <Icon
                name="lucide:star"
                aria-hidden="true"
              />
              {{ t('cms.settings.languages.defaultBadge') }}
            </span>
            <!-- A hidden language: being translated, or ready to activate (a view of the readiness, not a stored state). -->
            <span
              v-else-if="!isActive(language) && readyFor(language)"
              class="lang-row__badge lang-row__badge--ready"
              :title="t('cms.settings.languages.readiness.badgeReadyTooltip')"
            >{{ t('cms.settings.languages.readiness.badgeReady') }}</span>
            <span
              v-else-if="!isActive(language)"
              class="lang-row__badge"
              :title="t('cms.settings.languages.offTooltip')"
            >{{ t('cms.settings.languages.offBadge') }}</span>

            <span
              class="lang-row__switch"
              :title="switchTitle(language)"
            >
              <AdminSwitch
                :model-value="isActive(language)"
                :label="t('cms.settings.languages.activeFor', { name: language.nativeName })"
                :disabled="locked || language.isDefault || (!isActive(language) && !readyFor(language))"
                @update:model-value="toggle(language, $event)"
              />
            </span>

            <AdminMenu
              :label="t('cms.settings.languages.actions', { name: language.nativeName })"
              :items="menuItems(language, index)"
              :disabled="locked"
              @select="onMenu(language, index, $event)"
            />

            <!-- Readiness of a hidden language (020-5): on what is published. -->
            <div
              v-if="canSeeReadiness && !language.isDefault && !language.active && readinessOf[language.code]"
              class="lang-ready"
            >
              <p
                v-if="checkingOf(language.code)"
                class="lang-ready__line"
                role="status"
              >
                <Icon
                  name="lucide:loader"
                  class="lang-ready__spin"
                  aria-hidden="true"
                />
                {{ checkingOf(language.code)!.total > 0
                  ? t('cms.settings.languages.readiness.checking', { done: formatCount(checkingOf(language.code)!.done), total: formatCount(checkingOf(language.code)!.total) })
                  : t('cms.settings.languages.readiness.checkingStart') }}
              </p>
              <p
                v-else-if="failureOf(language.code)"
                class="lang-ready__line lang-ready__line--error"
                role="alert"
              >
                {{ t(failureOf(language.code)!.changed ? 'cms.settings.languages.readiness.changing' : 'cms.settings.languages.readiness.failed') }}
                <button
                  type="button"
                  class="lang-ready__link"
                  @click="checkReadiness(language.code)"
                >
                  {{ t('cms.settings.languages.readiness.retry') }}
                </button>
              </p>
              <template v-else-if="summaryOf(language.code)">
                <p
                  class="lang-ready__line"
                  :class="summaryOf(language.code)!.ready ? 'lang-ready__line--ready' : 'lang-ready__line--missing'"
                  role="status"
                >
                  <Icon
                    :name="summaryOf(language.code)!.ready ? 'lucide:circle-check' : 'lucide:circle-dot'"
                    aria-hidden="true"
                  />
                  <strong class="lang-ready__state">{{ t(summaryOf(language.code)!.ready ? 'cms.settings.languages.readiness.statusReady' : 'cms.settings.languages.readiness.statusNotReady') }}</strong>
                  <button
                    type="button"
                    class="lang-ready__link"
                    @click="checkReadiness(language.code)"
                  >
                    {{ t('cms.settings.languages.readiness.recheck') }}
                  </button>
                </p>
                <div class="lang-ready__progress">
                  <span class="lang-ready__label">{{ t('cms.settings.languages.readiness.published', {
                    translated: formatCount(summaryOf(language.code)!.translated),
                    total: formatCount(summaryOf(language.code)!.total),
                  }) }}</span>
                  <span
                    class="lang-ready__bar"
                    role="progressbar"
                    :aria-label="t('cms.settings.languages.readiness.publishedBar')"
                    aria-valuemin="0"
                    :aria-valuemax="summaryOf(language.code)!.total"
                    :aria-valuenow="summaryOf(language.code)!.translated"
                  >
                    <span
                      class="lang-ready__fill"
                      :style="{ width: `${share(summaryOf(language.code)!)}%` }"
                    />
                  </span>
                </div>
                <dl
                  v-if="!summaryOf(language.code)!.ready"
                  class="lang-ready__stats"
                >
                  <div>
                    <dt>{{ t('cms.settings.languages.readiness.statPublished') }}</dt>
                    <dd>{{ formatCount(summaryOf(language.code)!.translated) }}</dd>
                  </div>
                  <div>
                    <dt>{{ t('cms.settings.languages.readiness.statDrafted') }}</dt>
                    <dd>{{ formatCount(summaryOf(language.code)!.drafted) }}</dd>
                  </div>
                  <div>
                    <dt>{{ t('cms.settings.languages.readiness.statMissing') }}</dt>
                    <dd>{{ formatCount(summaryOf(language.code)!.missing - summaryOf(language.code)!.drafted) }}</dd>
                  </div>
                </dl>
                <p class="lang-ready__note">
                  {{ t('cms.settings.languages.readiness.visibility') }}
                </p>
                <details
                  v-if="!summaryOf(language.code)!.ready"
                  class="lang-ready__list"
                >
                  <summary>
                    {{ t('cms.settings.languages.readiness.documents', { count: formatCount(summaryOf(language.code)!.incomplete.length) }) }}
                    <Icon
                      name="lucide:chevron-down"
                      class="cms-disclosure"
                      aria-hidden="true"
                    />
                  </summary>
                  <ul class="lang-ready__rows">
                    <li
                      v-for="document in summaryOf(language.code)!.incomplete.slice(0, listed[language.code] ?? LIST_STEP)"
                      :key="document.id"
                      class="lang-ready__row"
                    >
                      <span
                        class="lang-ready__name"
                        :title="documentName(document)"
                      >{{ documentName(document) }}</span>
                      <span class="lang-ready__muted">
                        {{ documentKind(document) }} · {{ t('cms.settings.languages.readiness.rowMissing', { count: formatCount(document.total - document.translated) }) }}<template v-if="document.drafted > 0">
                          · {{ t('cms.settings.languages.readiness.rowDrafted', { count: formatCount(document.drafted) }) }}
                        </template>
                      </span>
                      <NuxtLink
                        :to="textsLink(document, language.code)"
                        class="lang-ready__link"
                      >
                        {{ t('cms.settings.languages.readiness.open') }}
                      </NuxtLink>
                    </li>
                  </ul>
                  <button
                    v-if="summaryOf(language.code)!.incomplete.length > (listed[language.code] ?? LIST_STEP)"
                    type="button"
                    class="lang-ready__link lang-ready__more"
                    @click="listed[language.code] = (listed[language.code] ?? LIST_STEP) + LIST_STEP"
                  >
                    {{ t('cms.settings.languages.readiness.more', {
                      shown: formatCount(Math.min(listed[language.code] ?? LIST_STEP, summaryOf(language.code)!.incomplete.length)),
                      total: formatCount(summaryOf(language.code)!.incomplete.length),
                    }) }}
                  </button>
                </details>
              </template>
            
            </div>
          </li>
        </ul>

        <div
          v-if="languages.length < 2"
          class="lang-empty"
        >
          <Icon
            name="lucide:languages"
            aria-hidden="true"
          />
          <p>{{ t('cms.settings.languages.monolingual') }}</p>
        </div>
      </section>
    </template>

    <AdminDialog
      v-model:open="deleteOpen"
      :title="t('cms.settings.languages.deleteTitle', { name: pendingDelete?.nativeName ?? '' })"
    >
      <div class="lang-confirm">
        <p>{{ t('cms.settings.languages.deleteBody') }}</p>
        <p class="lang-confirm__hint">
          {{ t('cms.settings.languages.deleteHint') }}
        </p>
      </div>
      <template #footer>
        <AdminButton
          variant="secondary"
          size="md"
          @click="pendingDelete = null"
        >
          {{ t('cms.common.cancel') }}
        </AdminButton>
        <AdminButton
          variant="destructive"
          size="md"
          @click="confirmDelete"
        >
          {{ t('cms.settings.languages.deleteConfirm') }}
        </AdminButton>
      </template>
    </AdminDialog>

  </AdminShell>
</template>

<style scoped>
.lang-bar {
  display: flex;
  max-width: 48rem;
  align-items: center;
  justify-content: flex-end;
  gap: var(--cms-space-4);
  margin-bottom: var(--cms-space-4);
}

.lang-bar__note {
  flex: 1;
}

.lang-bar :deep(.admin-button) {
  gap: var(--cms-space-2);
}

.lang-add {
  position: relative;
}

.lang-add__popover {
  position: absolute;
  top: calc(100% + var(--cms-space-2));
  right: 0;
  z-index: 10;
  width: min(24rem, calc(100vw - 2 * var(--cms-space-4)));
  padding: var(--cms-space-3);
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-lg);
  background: var(--cms-card);
  box-shadow: var(--cms-shadow-overlay);
}

.lang-card {
  max-width: 48rem;
  padding: var(--cms-space-2);
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-md);
  background: var(--cms-card);
}

.lang-list {
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;
}

.lang-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--cms-space-3);
  min-height: 3.5rem;
  padding: var(--cms-space-2) var(--cms-space-3) var(--cms-space-2) var(--cms-space-1);
  border-radius: var(--cms-radius-md);
}

/* Readiness of a hidden language: one line under the row, a list that opens (020-5). */
.lang-ready {
  display: grid;
  flex-basis: 100%;
  gap: var(--cms-space-1);
  margin-top: calc(-1 * var(--cms-space-1));
  padding-inline-start: calc(1.75rem + var(--cms-space-3));
  font-size: var(--cms-type-body-small-size);
}

.lang-ready__line {
  margin: 0;
  color: var(--cms-text-secondary);
  line-height: var(--cms-type-body-small-line);
}

/* The icon and the action flow with the text: one line while it fits. */
.lang-ready__line > :deep(svg),
.lang-ready__line > .iconify {
  margin-inline-end: var(--cms-space-1);
  vertical-align: -2px;
}

.lang-ready__line > .lang-ready__link {
  margin-inline-start: var(--cms-space-2);
}

.lang-ready__line--ready {
  color: var(--cms-success-text);
}

.lang-ready__line--missing {
  color: var(--cms-warning);
}

.lang-ready__line--error {
  color: var(--cms-destructive-text);
}

.lang-ready__state {
  font-weight: 600;
}

.lang-ready__progress {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--cms-space-1) var(--cms-space-3);
}

.lang-ready__label {
  color: var(--cms-foreground);
  font-variant-numeric: tabular-nums;
}

.lang-ready__bar {
  position: relative;
  flex: 0 1 14rem;
  height: 6px;
  overflow: hidden;
  border-radius: var(--cms-radius-full);
  background: var(--cms-surface-secondary);
}

.lang-ready__fill {
  position: absolute;
  inset-block: 0;
  inset-inline-start: 0;
  border-radius: inherit;
  background: var(--cms-success);
}

.lang-ready__stats {
  display: flex;
  flex-wrap: wrap;
  gap: var(--cms-space-1) var(--cms-space-6);
  margin: 0;
}

.lang-ready__stats div {
  display: flex;
  align-items: baseline;
  gap: var(--cms-space-1);
}

.lang-ready__stats dt {
  color: var(--cms-text-secondary);
}

.lang-ready__stats dd {
  margin: 0;
  color: var(--cms-foreground);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.lang-ready__note {
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-helper-size);
}

.lang-ready__muted {
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-helper-size);
}

.lang-ready__spin {
  animation: lang-ready-spin 1s linear infinite;
}

@keyframes lang-ready-spin {
  to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
  .lang-ready__spin {
    animation: none;
  }
}

.lang-ready__link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--cms-primary);
  font: inherit;
  font-size: var(--cms-type-helper-size);
  text-decoration: none;
  cursor: pointer;
}

.lang-ready__link:hover {
  text-decoration: underline;
}

.lang-ready__link:focus-visible {
  outline: 2px solid var(--cms-ring);
  outline-offset: 2px;
  border-radius: var(--cms-radius-sm);
}

.lang-ready__list summary {
  cursor: pointer;
  color: var(--cms-text-secondary);
}

.lang-ready__rows {
  max-height: 20rem;
  overflow-y: auto;
  margin: var(--cms-space-1) 0 0;
  padding: 0;
  border-top: var(--cms-border-width) solid var(--cms-border-subtle);
  list-style: none;
}

.lang-ready__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: baseline;
  gap: var(--cms-space-3);
  padding: 4px 0;
  border-bottom: var(--cms-border-width) solid var(--cms-border-subtle);
}

.lang-ready__name {
  overflow: hidden;
  color: var(--cms-foreground);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lang-ready__more {
  justify-self: start;
  margin-top: var(--cms-space-1);
}

.lang-row + .lang-row {
  border-top: var(--cms-border-width) solid var(--cms-border-subtle);
}

.lang-row:hover {
  background: var(--cms-surface-hover);
}

.lang-row--dragging {
  opacity: 0.5;
}

.lang-row--drop {
  box-shadow: inset 0 2px 0 var(--cms-primary);
}

.lang-row--off .lang-row__native {
  color: var(--cms-text-secondary);
}

.lang-row__handle {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 1.75rem;
  height: var(--cms-control-sm);
  padding: 0;
  border: 0;
  border-radius: var(--cms-radius-sm);
  background: transparent;
  color: var(--cms-text-tertiary);
  cursor: grab;
}

.lang-row__handle:active {
  cursor: grabbing;
}

.lang-row__handle:focus-visible {
  outline: none;
  box-shadow: var(--cms-focus-ring);
}

.lang-row__handle:disabled {
  visibility: hidden;
}

.lang-row__names {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0 var(--cms-space-3);
  min-width: 0;
}

.lang-row__native {
  font-weight: var(--cms-type-label-large-weight);
}

.lang-row__secondary {
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
}

.lang-row__badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: var(--cms-space-1);
  padding: 2px var(--cms-space-2);
  border-radius: var(--cms-radius-full);
  background: var(--cms-surface-secondary);
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-label-small-size);
  font-weight: 600;
}

.lang-row__badge--ready {
  background: var(--cms-success-subtle);
  color: var(--cms-success-text);
}

.lang-row__badge--default {
  background: var(--cms-primary-subtle);
  color: var(--cms-primary);
}

/* The switch speaks for itself next to the name; its label stays for screen readers. */
.lang-row__switch :deep(.admin-switch__copy) {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.lang-empty {
  display: flex;
  align-items: center;
  gap: var(--cms-space-3);
  margin: 0 var(--cms-space-2) var(--cms-space-2);
  padding: var(--cms-space-4);
  border: var(--cms-border-width) dashed var(--cms-border);
  border-radius: var(--cms-radius-md);
  color: var(--cms-text-secondary);
}

.lang-empty p {
  margin: 0;
}

.lang-confirm p {
  margin: 0 0 var(--cms-space-3);
}

.lang-confirm__hint {
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
}
</style>
