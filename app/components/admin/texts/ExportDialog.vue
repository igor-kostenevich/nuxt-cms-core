<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useAdminI18n } from '../../../admin/useAdminI18n'
import { formatCount } from '../../../admin/texts-rows'
import type { DiscoveryResult } from '../../../admin/discovery'
import type { useAdminDiscovery } from '../../../admin/useAdminDiscovery'
import type { useAdminTextsScreen } from '../../../admin/useAdminTextsScreen'
import {
  CancelledError,
  downloadText,
  ExportSchemaError,
  ExportTooLargeError,
  UnsavedTextsError,
  useAdminTranslationFile,
  type CancelSignal,
} from '../../../admin/useAdminTranslationFile'
import { adminErrorKey } from '../../../admin/error-key'
import type { CmsTextsEntryRow } from '../../../data/repositories/texts-screen.repository'
import type { CmsTextsSelection } from '../../../data/repositories/texts-file.repository'

// Export of a translation file (010c-4): one translation language, untranslated
// texts or all; pages, site texts and collections, down to chosen entries.
// Everything is chosen at first, so the usual export of all texts is one click.
// Pending texts are saved and the fields of the chosen pages and types made
// current first; what is not current is listed, and an export without it is a
// choice, never silent. Closing the dialog stops the work.
const props = defineProps<{
  languages: { code: string, name: string }[]
  originalName: string
  initialLocale: string | null
  pages: { key: string, label: string }[]
  groups: { key: string, label: string }[]
  types: { key: string, label: string }[]
  /** The screen and its discovery: the file works through them (010c-4). */
  screen: ReturnType<typeof useAdminTextsScreen>
  discovery: ReturnType<typeof useAdminDiscovery>
}>()

const open = defineModel<boolean>('open', { required: true })
const { t, locale: adminLocale } = useAdminI18n()
// Built here, so the CSV and HTML parsers load with this dialog only.
const file = useAdminTranslationFile(props.screen, props.discovery, t, () => adminLocale.value)

const signal = reactive<CancelSignal>({ cancelled: false })
onBeforeUnmount(() => {
  signal.cancelled = true
})

const locale = ref(props.initialLocale ?? props.languages[0]?.code ?? '')
const which = ref<'untranslated' | 'all'>('untranslated')
const untranslatedOnly = computed(() => which.value === 'untranslated')

/** What is chosen, everything at first. */
const chosenPages = reactive(new Set(props.pages.map(page => page.key)))
const chosenGroups = reactive(new Set(props.groups.map(group => group.key)))

interface TypeState {
  on: boolean
  mode: 'all' | 'chosen'
  archived: boolean
  chosen: Set<string>
  search: string
  found: CmsTextsEntryRow[]
  /** The settings of the collection are shown. */
  expanded: boolean
}

const typeStates = reactive<Record<string, TypeState>>(Object.fromEntries(
  props.types.map(type => [type.key, { on: true, mode: 'all', archived: false, chosen: new Set<string>(), search: '', found: [], expanded: false } as TypeState]),
))

// ── Selection ────────────────────────────────────────────────────────

const selection = computed<CmsTextsSelection>(() => {
  const value: CmsTextsSelection = {}

  if (chosenPages.size > 0) {
    value.pages = chosenPages.size === props.pages.length ? '*' : [...chosenPages]
  }

  if (chosenGroups.size > 0) {
    value.texts = chosenGroups.size === props.groups.length ? '*' : [...chosenGroups]
  }

  const chosenTypes = Object.entries(typeStates).filter(([, state]) => state.on && (state.mode === 'all' || state.chosen.size > 0))

  if (chosenTypes.length > 0) {
    value.types = Object.fromEntries(chosenTypes.map(([key, state]) => [key, { entries: state.mode === 'all' ? '*' : [...state.chosen], archived: state.archived }]))
  }

  return value
})

const empty = computed(() => Object.keys(selection.value).length === 0)

/** A group of checkboxes: all, none or in between (the header box and Select all). */
function boxState(chosen: number, total: number) {
  return { checked: total > 0 && chosen === total, indeterminate: chosen > 0 && chosen < total }
}

const pagesBox = computed(() => boxState(chosenPages.size, props.pages.length))
const groupsBox = computed(() => boxState(chosenGroups.size, props.groups.length))
const typesOn = computed(() => Object.values(typeStates).filter(state => state.on).length)
const typesBox = computed(() => boxState(typesOn.value, props.types.length))
const everythingBox = computed(() => boxState(
  chosenPages.size + chosenGroups.size + typesOn.value,
  props.pages.length + props.groups.length + props.types.length,
))

function setAll(set: Set<string>, keys: string[], on: boolean) {
  set.clear()

  if (on) {
    keys.forEach(key => set.add(key))
  }
}

function toggle(set: Set<string>, key: string, on: boolean) {
  if (on) {
    set.add(key)
  } else {
    set.delete(key)
  }
}

function setTypes(on: boolean) {
  for (const state of Object.values(typeStates)) {
    state.on = on
  }
}

function setEverything(on: boolean) {
  setAll(chosenPages, props.pages.map(page => page.key), on)
  setAll(chosenGroups, props.groups.map(group => group.key), on)
  setTypes(on)
}

// ── Entries of a collection (on request) ─────────────────────────────

let searchTimer: ReturnType<typeof setTimeout> | null = null

function findEntries(type: string) {
  const state = typeStates[type]!

  if (searchTimer) {
    clearTimeout(searchTimer)
  }

  searchTimer = setTimeout(async () => {
    // Through the screen's data (its repository, the schema it knows), not the component's own.
    state.found = await props.screen.findEntries(type, {
      search: state.search.trim() || null,
      archived: state.archived ? null : false,
      limit: 50,
    }).catch(() => [])
  }, 250)
}

function setMode(type: string, mode: 'all' | 'chosen') {
  typeStates[type]!.mode = mode

  if (mode === 'chosen') {
    findEntries(type)
  }
}

function summary(type: string) {
  const state = typeStates[type]!
  const base = state.mode === 'all'
    ? t('cms.texts.file.allEntries')
    : state.chosen.size > 0 ? t('cms.texts.file.chosenCount', { count: state.chosen.size }) : t('cms.texts.file.noneChosen')
  return state.archived ? `${base} · ${t('cms.texts.file.withArchive')}` : base
}

// ── Run ──────────────────────────────────────────────────────────────

type Step = 'choose' | 'preparing' | 'incomplete' | 'exporting' | 'done' | 'error'
const step = ref<Step>('choose')
const incomplete = ref<DiscoveryResult[]>([])
const progress = ref(0)
const exported = ref(0)
const message = ref('')

function targetName(result: DiscoveryResult) {
  return 'page' in result.target
    ? props.pages.find(page => 'page' in result.target && page.key === result.target.page)?.label ?? result.target.page
    : props.types.find(type => 'type' in result.target && type.key === result.target.type)?.label ?? result.target.type
}

function reasonOf(result: DiscoveryResult) {
  if (result.status === 'failed' && result.reason) {
    return t(`cms.texts.discovery.reasons.${result.reason}`)
  }

  return t(`cms.texts.file.discoveryStatus.${result.status}`)
}

function fail(cause: unknown) {
  if (cause instanceof CancelledError) {
    return
  }

  step.value = 'error'
  message.value = cause instanceof UnsavedTextsError
    ? t('cms.texts.file.unsaved')
    : cause instanceof ExportTooLargeError
      ? t('cms.texts.file.tooLarge', { rows: formatCount(cause.rows) })
      : cause instanceof ExportSchemaError
        ? t(cause.status === 'stale' ? 'cms.texts.file.schemaNeededStale' : 'cms.texts.file.schemaNeeded')
        : t(adminErrorKey(cause))
}

/** The stage the preparation is in, as the person reads it. */
const preparingText = computed(() => props.discovery.progress.value.running
  ? t('cms.texts.file.updatingFields', { done: props.discovery.progress.value.done, total: props.discovery.progress.value.total })
  : t('cms.texts.file.preparing'))

async function prepare() {
  step.value = 'preparing'

  try {
    incomplete.value = await file.prepareExport(selection.value, signal)

    if (incomplete.value.length > 0) {
      step.value = 'incomplete'
      return
    }

    await run()
  } catch (cause) {
    fail(cause)
  }
}

async function run() {
  step.value = 'exporting'
  progress.value = 0

  try {
    const result = await file.runExport(locale.value, selection.value, untranslatedOnly.value, (docs) => {
      progress.value = docs
    }, signal)
    exported.value = result.rows
    downloadText(`texts-${locale.value}-${new Date().toISOString().slice(0, 10)}.csv`, result.csv)
    step.value = 'done'
  } catch (cause) {
    fail(cause)
  }
}

// ── Instructions for a translator or an AI ───────────────────────────

const copied = ref(false)

async function copyPrompt() {
  const language = props.languages.find(item => item.code === locale.value)
  await navigator.clipboard.writeText(t('cms.texts.file.prompt', {
    from: props.originalName,
    to: language?.name ?? locale.value,
    code: locale.value,
  }))
  copied.value = true
  setTimeout(() => {
    copied.value = false
  }, 2000)
}

// Each opening starts over (the dialog is mounted open).
watch(open, (value) => {
  if (value) {
    step.value = 'choose'
    message.value = ''
  }
}, { immediate: true })
</script>

<template>
  <AdminDialog
    v-model:open="open"
    :title="t('cms.texts.file.exportTitle')"
    size="lg"
  >
    <div
      v-if="step === 'choose'"
      class="file-export"
    >
      <div class="file-export__row">
        <AdminSelect
          v-model="locale"
          class="file-export__language"
          :options="languages.map(language => ({ value: language.code, label: language.name }))"
          :label="t('cms.texts.file.language')"
          size="sm"
        />
        <AdminRadioGroup
          v-model="which"
          :label="t('cms.texts.file.which')"
          inline
          :options="[{ value: 'untranslated', label: t('cms.texts.file.untranslated') }, { value: 'all', label: t('cms.texts.file.all') }]"
        />
        <AdminCheckbox
          class="file-export__all"
          :model-value="everythingBox.checked"
          :indeterminate="everythingBox.indeterminate"
          :label="t('cms.texts.file.selectAll')"
          @update:model-value="setEverything($event)"
        />
      </div>

      <div class="file-export__columns">
        <fieldset class="file-export__group">
          <legend>
            <AdminCheckbox
              :model-value="pagesBox.checked"
              :indeterminate="pagesBox.indeterminate"
              :label="t('cms.texts.pages')"
              @update:model-value="setAll(chosenPages, pages.map(page => page.key), $event)"
            />
          </legend>
          <div class="file-export__list">
            <AdminCheckbox
              v-for="page in pages"
              :key="page.key"
              :model-value="chosenPages.has(page.key)"
              :label="page.label"
              @update:model-value="toggle(chosenPages, page.key, $event)"
            />
          </div>
        </fieldset>

        <fieldset class="file-export__group">
          <legend>
            <AdminCheckbox
              :model-value="groupsBox.checked"
              :indeterminate="groupsBox.indeterminate"
              :label="t('cms.texts.siteTexts')"
              @update:model-value="setAll(chosenGroups, groups.map(group => group.key), $event)"
            />
          </legend>
          <div class="file-export__list">
            <AdminCheckbox
              v-for="group in groups"
              :key="group.key"
              :model-value="chosenGroups.has(group.key)"
              :label="group.label"
              @update:model-value="toggle(chosenGroups, group.key, $event)"
            />
          </div>
        </fieldset>

        <fieldset class="file-export__group">
          <legend>
            <AdminCheckbox
              :model-value="typesBox.checked"
              :indeterminate="typesBox.indeterminate"
              :label="t('cms.texts.collections')"
              @update:model-value="setTypes($event)"
            />
          </legend>
          <div class="file-export__list">
            <div
              v-for="type in props.types"
              :key="type.key"
              class="file-export__type"
            >
              <div class="file-export__type-row">
                <AdminCheckbox
                  v-model="typeStates[type.key]!.on"
                  :label="type.label"
                />
                <span class="file-export__summary">{{ summary(type.key) }}</span>
                <AdminButton
                  variant="ghost"
                  size="xs"
                  icon-only
                  :aria-expanded="typeStates[type.key]!.expanded"
                  :aria-label="t('cms.texts.file.entryOptions', { name: type.label })"
                  :title="t('cms.texts.file.entryOptions', { name: type.label })"
                  @click="typeStates[type.key]!.expanded = !typeStates[type.key]!.expanded"
                >
                  <Icon
                    :name="typeStates[type.key]!.expanded ? 'lucide:chevron-up' : 'lucide:chevron-down'"
                    aria-hidden="true"
                  />
                </AdminButton>
              </div>
              <div
                v-if="typeStates[type.key]!.expanded"
                class="file-export__type-options"
              >
                <AdminRadioGroup
                  :model-value="typeStates[type.key]!.mode"
                  :label="type.label"
                  inline
                  :options="[{ value: 'all', label: t('cms.texts.file.allEntries') }, { value: 'chosen', label: t('cms.texts.file.chosenEntries') }]"
                  @update:model-value="setMode(type.key, $event as 'all' | 'chosen')"
                />
                <AdminCheckbox
                  v-model="typeStates[type.key]!.archived"
                  :label="t('cms.texts.file.includeArchived')"
                  @update:model-value="typeStates[type.key]!.mode === 'chosen' && findEntries(type.key)"
                />
                <template v-if="typeStates[type.key]!.mode === 'chosen'">
                  <AdminInput
                    v-model="typeStates[type.key]!.search"
                    :label="t('cms.texts.findEntry')"
                    hide-label
                    size="sm"
                    :placeholder="t('cms.texts.findEntry')"
                    @update:model-value="findEntries(type.key)"
                  />
                  <div class="file-export__entries">
                    <AdminCheckbox
                      v-for="entry in typeStates[type.key]!.found"
                      :key="entry.id"
                      :model-value="typeStates[type.key]!.chosen.has(entry.id)"
                      :label="entry.title || t('cms.texts.untitled')"
                      @update:model-value="toggle(typeStates[type.key]!.chosen, entry.id, $event)"
                    />
                  </div>
                </template>
              </div>
            </div>
          </div>
        </fieldset>
      </div>
    </div>

    <p
      v-else-if="step === 'preparing'"
      class="file-export__status"
      role="status"
    >
      {{ preparingText }}
    </p>

    <div
      v-else-if="step === 'incomplete'"
      class="file-export__incomplete"
    >
      <AdminAlert
        tone="warning"
        :title="t('cms.texts.file.incompleteTitle')"
      />
      <ul class="file-export__list-text">
        <li
          v-for="result in incomplete"
          :key="JSON.stringify(result.target)"
        >
          <strong>{{ targetName(result) }}</strong> — {{ reasonOf(result) }}
        </li>
      </ul>
      <p class="file-export__status">
        {{ t('cms.texts.file.incompleteText') }}
      </p>
    </div>

    <p
      v-else-if="step === 'exporting'"
      class="file-export__status"
      role="status"
    >
      {{ t('cms.texts.file.exporting', { docs: formatCount(progress) }) }}
    </p>

    <p
      v-else-if="step === 'done'"
      class="file-export__status"
      role="status"
    >
      {{ t('cms.texts.file.exported', { rows: formatCount(exported) }) }}
    </p>

    <AdminAlert
      v-else
      tone="danger"
      :title="message"
    />

    <template #footer>
      <AdminButton
        variant="ghost"
        size="md"
        class="file-export__prompt"
        @click="copyPrompt"
      >
        <Icon
          :name="copied ? 'lucide:check' : 'lucide:clipboard'"
          aria-hidden="true"
        />
        {{ copied ? t('cms.texts.file.promptCopied') : t('cms.texts.file.copyPrompt') }}
      </AdminButton>
      <AdminButton
        variant="secondary"
        size="md"
        @click="open = false"
      >
        {{ step === 'done' ? t('cms.common.close') : t('cms.common.cancel') }}
      </AdminButton>
      <template v-if="step === 'incomplete'">
        <AdminButton
          variant="secondary"
          size="md"
          @click="prepare"
        >
          {{ t('cms.texts.discovery.retry') }}
        </AdminButton>
        <AdminButton
          variant="primary"
          size="md"
          @click="run"
        >
          {{ t('cms.texts.file.exportAvailable') }}
        </AdminButton>
      </template>
      <AdminButton
        v-else-if="step === 'choose' || step === 'error'"
        variant="primary"
        size="md"
        :disabled="empty || !locale"
        @click="prepare"
      >
        {{ t('cms.texts.file.export') }}
      </AdminButton>
    </template>
  </AdminDialog>
</template>

<style scoped>
.file-export {
  display: grid;
  gap: var(--cms-space-3);
}

.file-export__row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--cms-space-5);
}

.file-export__language {
  width: 14rem;
}

.file-export__all {
  margin-left: auto;
}

.file-export__columns {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: start;
  gap: var(--cms-space-3);
}

.file-export__group {
  display: grid;
  gap: var(--cms-space-1);
  min-width: 0;
  margin: 0;
  padding: var(--cms-space-2) var(--cms-space-3) var(--cms-space-3);
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-sm);
}

.file-export__group legend {
  padding: 0 var(--cms-space-1);
  font-weight: 600;
}

.file-export__list {
  display: grid;
  gap: var(--cms-space-1);
  max-height: 15rem;
  overflow: auto;
}

.file-export__type-row {
  display: flex;
  align-items: center;
  gap: var(--cms-space-2);
}

.file-export__summary {
  margin-left: auto;
  overflow: hidden;
  color: var(--cms-text-tertiary);
  font-size: var(--cms-type-helper-size);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-export__type-options {
  display: grid;
  gap: var(--cms-space-2);
  margin: var(--cms-space-1) 0 var(--cms-space-2) var(--cms-space-5);
  padding-left: var(--cms-space-3);
  border-left: 2px solid var(--cms-border-subtle);
}

.file-export__entries {
  display: grid;
  gap: var(--cms-space-1);
  max-height: 10rem;
  overflow: auto;
}

.file-export__status {
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
}

.file-export__incomplete {
  display: grid;
  gap: var(--cms-space-3);
}

.file-export__list-text {
  display: grid;
  gap: var(--cms-space-1);
  margin: 0;
  padding-left: var(--cms-space-5);
  font-size: var(--cms-type-body-small-size);
}

.file-export__prompt {
  margin-right: auto;
}

@media (max-width: 900px) {
  .file-export__columns {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
