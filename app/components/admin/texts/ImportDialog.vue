<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { useAdminI18n } from '../../../admin/useAdminI18n'
import { formatCount } from '../../../admin/texts-rows'
import type { useAdminDiscovery } from '../../../admin/useAdminDiscovery'
import type { useAdminTextsScreen } from '../../../admin/useAdminTextsScreen'
import { adminErrorKey } from '../../../admin/error-key'
import { CmsDataError } from '../../../data/errors'
import { FILE_LIMITS, type ImportProblem, type ReadFile } from '../../../admin/translation-file/file'
import FilePager from './FilePager.vue'
import ReviewValue from './ReviewValue.vue'
import {
  CancelledError,
  categoryOf,
  downloadText,
  ImportRunningError,
  reportToCsv,
  UnsavedTextsError,
  useAdminTranslationFile,
  type CancelSignal,
  type ReportRow,
  type ReviewPhase,
  type ReviewRow,
} from '../../../admin/useAdminTranslationFile'

// Import of a translation file (010c-4): Upload → Review → Complete. Review is
// the server's answer for every row, nothing written: what each row is (new,
// a replacement, the same, left out, a problem), with the original and the
// translation to come. Import writes the drafts in batches, checking each row
// again (a change since Review is a conflict, Overwrite or not). The report is
// what Import did. Nothing is published. Texts are shown as text only: a
// formatted text as its words, never as HTML.
const props = defineProps<{
  /** Translation languages of the site: code and name. */
  languages: { code: string, name: string }[]
  /** The screen and its discovery: the file works through them (010c-4). */
  screen: ReturnType<typeof useAdminTextsScreen>
  discovery: ReturnType<typeof useAdminDiscovery>
}>()

const open = defineModel<boolean>('open', { required: true })

const emit = defineEmits<{
  /** Import went through with nothing to look at: the dialog closes, the screen says so (a toast). */
  imported: [result: { locale: string, count: number }]
}>()
const { t, locale: adminLocale } = useAdminI18n()
// Built here, so the CSV and HTML parsers load with this dialog only.
const file = useAdminTranslationFile(props.screen, props.discovery, t, () => adminLocale.value)

const PAGE_SIZE = 50

type Step = 'upload' | 'review' | 'applying' | 'complete'
const step = ref<Step>('upload')
const uploadError = ref('')
const working = ref(false)
const stage = ref('')
const done = ref(0)
const total = ref(0)
const batch = ref(0)
const batches = ref(0)
const read = shallowRef<ReadFile | null>(null)
const rows = shallowRef<ReviewRow[]>([])
const report = shallowRef<ReportRow[]>([])
const stopped = shallowRef<unknown>(null)
const refreshFailed = ref(false)
const overwrite = ref(false)
const filter = ref<'problems' | 'ready' | 'all'>('problems')
const reportFilter = ref<'problems' | 'all'>('problems')
const page = ref(0)
const reportPage = ref(0)

// Closing the dialog or leaving stops Upload and Review; Import cannot be left.
const signal = reactive<CancelSignal>({ cancelled: false })
onBeforeUnmount(() => {
  signal.cancelled = true
})

const languageName = computed(() => props.languages.find(language => language.code === read.value?.locale)?.name ?? read.value?.locale ?? '')

// ── Upload and Review ────────────────────────────────────────────────

function progressText(phase: ReviewPhase) {
  return t(phase === 'kinds' ? 'cms.texts.file.checkingFields' : 'cms.texts.file.checkingRows')
}

async function onFiles(files: File[]) {
  const chosen = files[0]

  if (!chosen || working.value) {
    return
  }

  uploadError.value = ''

  if (chosen.size > FILE_LIMITS.bytes) {
    uploadError.value = t('cms.texts.file.fileTooLarge')
    return
  }

  working.value = true
  stage.value = t('cms.texts.file.reading')
  done.value = 0
  total.value = 0

  try {
    const result = file.readFile(await chosen.text(), props.languages.map(language => language.code))

    if (!result.locale || (result.rows.length === 0 && result.problems.length > 0)) {
      uploadError.value = result.problems[0] ? problemText(result.problems[0].code, result.problems[0].params) : t('cms.texts.file.noRows')
      return
    }

    read.value = result
    rows.value = await file.review(result, (phase, count, all) => {
      stage.value = progressText(phase)
      done.value = count
      total.value = all
    }, signal)
    overwrite.value = false
    page.value = 0
    filter.value = rows.value.some(row => categoryOf(row, false) === 'problem') ? 'problems' : 'ready'
    step.value = 'review'
  } catch (cause) {
    if (!(cause instanceof CancelledError)) {
      uploadError.value = cause instanceof UnsavedTextsError ? t('cms.texts.file.unsaved') : t(adminErrorKey(cause))
    }
  } finally {
    working.value = false
  }
}

/** The plan in numbers: what Import will write, what it leaves, what is wrong. */
const counts = computed(() => {
  const plan: Record<string, number> = {}
  const add = (key: string) => {
    plan[key] = (plan[key] ?? 0) + 1
  }

  for (const row of rows.value) {
    const category = categoryOf(row, overwrite.value)

    if (category === 'new') {
      add('new')
    } else if (category === 'replace') {
      add('replace')
    } else if (category === 'skipped' && row.status === 'exists') {
      add('existsSkipped')
    } else {
      add(row.status)
    }
  }

  return plan
})

const existing = computed(() => rows.value.filter(row => row.status === 'exists').length)
const toWrite = computed(() => (counts.value.new ?? 0) + (counts.value.replace ?? 0))

const PLAN_ORDER = [
  'new', 'replace', 'existsSkipped', 'already_applied', 'empty', 'open_in_editor',
  'original_changed', 'kind_changed', 'invalid', 'not_a_text', 'not_found', 'schema', 'duplicate', 'file',
]
const PROBLEMS = new Set(['original_changed', 'kind_changed', 'invalid', 'not_a_text', 'not_found', 'schema', 'duplicate', 'file'])

const shown = computed(() => rows.value.filter((row) => {
  if (filter.value === 'all') {
    return true
  }

  const category = categoryOf(row, overwrite.value)
  return filter.value === 'ready' ? category === 'new' || category === 'replace' : category === 'problem'
}))
const shownPage = computed(() => shown.value.slice(page.value * PAGE_SIZE, (page.value + 1) * PAGE_SIZE))

watch([filter, overwrite], () => {
  page.value = 0
})

function rowLabel(row: ReviewRow) {
  if (row.status === 'ready') {
    return t('cms.texts.file.status.new')
  }

  if (row.status === 'exists') {
    return t(overwrite.value ? 'cms.texts.file.status.replace' : 'cms.texts.file.status.existsSkipped')
  }

  return t(`cms.texts.file.status.${row.status}`)
}

function reasonText(reason: string | null) {
  if (!reason) {
    return ''
  }

  const key = `cms.texts.file.reason.${reason}`
  const text = t(key)
  return text === key ? t('cms.texts.file.reason.other') : text
}

/** A problem of the file or of a cell, in the words of the admin: never the text of a server or a parser. */
function problemText(code: string, params?: Record<string, string | number> | null) {
  const key = `cms.texts.file.problems.${code}`
  // `what` names the cell ("original" / "translation") in the words of the admin.
  let words = params

  if (params && typeof params.what === 'string') {
    const what = t(`cms.texts.file.problems.what.${params.what}`)
    // `subject`: the same word where it starts a sentence.
    words = { ...params, what, subject: what.charAt(0).toUpperCase() + what.slice(1) }
  }
  const text = t(key, words ?? undefined)
  return text === key ? t('cms.texts.file.problems.other') : text
}

/** The rule that refused a text (`required`, `too_long`, …), or a problem of the file. */
function ruleText(code: string | null, params?: Record<string, string | number> | null) {
  if (!code) {
    return ''
  }

  const key = `cms.texts.file.rules.${code}`
  const text = t(key)
  return text === key ? problemText(code, params) : text
}

/** Why a row is not written, for a problem or a row left out. */
function why(row: ReviewRow) {
  if (row.status === 'file') {
    return problemText(row.reason ?? '', row.params)
  }

  if (row.status === 'invalid') {
    return ruleText(row.reason)
  }

  return reasonText(row.status)
}

/** More about a row of the report: the rule or problem, or the code of an error the server gave. */
function detailText(row: ReportRow) {
  if (!row.detail) {
    return ''
  }

  return row.reason === 'error' ? t('cms.texts.file.errorCode', { code: row.detail }) : ruleText(row.detail, row.params)
}

const warnings = computed<ImportProblem[]>(() => read.value?.warnings ?? [])

// ── Import ───────────────────────────────────────────────────────────

async function importFile() {
  if (step.value === 'applying' || !read.value?.locale) {
    return
  }

  step.value = 'applying'
  done.value = 0
  total.value = toWrite.value
  batch.value = 0
  batches.value = 0
  stopped.value = null
  refreshFailed.value = false

  try {
    const result = await file.apply(read.value.locale, rows.value, overwrite.value, (count, all, index, count2) => {
      done.value = count
      total.value = all
      batch.value = index
      batches.value = count2
    }, signal)
    report.value = result.report
    stopped.value = result.stopped
    refreshFailed.value = result.refreshFailed
  } catch (cause) {
    // A second import in this tab is refused; anything else is shown as a stop.
    if (!(cause instanceof ImportRunningError)) {
      stopped.value = cause
    }
  }

  reportPage.value = 0
  reportFilter.value = 'problems'
  step.value = 'complete'

  // Nothing to look at (no stop, no failed refresh, no row that needs a look): no report screen.
  if (!stopped.value && !refreshFailed.value && reportShown.value.length === 0) {
    emit('imported', { locale: read.value.locale, count: reportCounts.value.applied ?? 0 })
    open.value = false
  }
}

const reportCounts = computed(() => {
  const result: Record<string, number> = {}

  for (const row of report.value) {
    result[row.status] = (result[row.status] ?? 0) + 1
  }

  return result
})

const REPORT_ORDER = ['applied', 'already_applied', 'conflict', 'skipped', 'failed', 'unconfirmed', 'not_sent']

const reportShown = computed(() => report.value.filter(row =>
  reportFilter.value === 'all'
    // The rows that need a look: not written, and not for an empty cell.
    ? true
    : !['applied', 'already_applied'].includes(row.status) && !(row.status === 'skipped' && row.reason === 'empty')))
const reportPageRows = computed(() => reportShown.value.slice(reportPage.value * PAGE_SIZE, (reportPage.value + 1) * PAGE_SIZE))
const contextOf = computed(() => new Map(rows.value.map(row => [row.line, row.context])))

watch(reportFilter, () => {
  reportPage.value = 0
})

/** Why Import stopped, in a sentence without its end mark (the line adds one). */
const stoppedMessage = computed(() => {
  const cause = stopped.value

  if (!cause) {
    return ''
  }

  // No answer or a lost connection: the batch it was in may have been written.
  const text = cause instanceof UnsavedTextsError
    ? t('cms.texts.file.unsaved')
    : cause instanceof CmsDataError && cause.code === 'unknown'
      ? t('cms.texts.file.noAnswerStop')
      : t(adminErrorKey(cause))
  return text.replace(/[.\s]+$/, '')
})

function downloadReport() {
  downloadText(`texts-${read.value?.locale ?? ''}-report.csv`, reportToCsv(report.value, detailText))
}

// ── Not to be left half way ──────────────────────────────────────────

/** A reload or closing the tab during Import asks first; what was written stays in the drafts. */
function warnBeforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault()
}

watch(step, (value) => {
  if (value === 'applying') {
    window.addEventListener('beforeunload', warnBeforeUnload)
  } else {
    window.removeEventListener('beforeunload', warnBeforeUnload)
  }
})

onBeforeUnmount(() => window.removeEventListener('beforeunload', warnBeforeUnload))

// Another page of the admin while Import writes: not until it is done.
onBeforeRouteLeave(() => step.value !== 'applying')

// Each opening starts over (the dialog is mounted open).
watch(open, (value) => {
  if (value) {
    step.value = 'upload'
    uploadError.value = ''
    read.value = null
    rows.value = []
    report.value = []
    overwrite.value = false
  }
}, { immediate: true })
</script>

<template>
  <AdminDialog
    v-model:open="open"
    :title="read && step !== 'upload' ? t('cms.texts.file.importTitleLanguage', { name: languageName }) : t('cms.texts.file.importTitle')"
    size="lg"
    :persistent="step === 'applying'"
  >
    <div
      v-if="step === 'upload'"
      class="file-import"
    >
      <AdminDropzone
        :title="t('cms.texts.file.dropTitle')"
        :hint="t('cms.texts.file.dropHint')"
        accept=".csv,text/csv"
        :disabled="working"
        :state="working ? 'uploading' : uploadError ? 'error' : 'idle'"
        :message="working ? undefined : uploadError || undefined"
        @files="onFiles"
      />
      <div
        v-if="working"
        class="file-import__progress"
        role="status"
      >
        <span>{{ stage }}<template v-if="total > 0"> · {{ formatCount(done) }} / {{ formatCount(total) }}</template></span>
        <progress
          v-if="total > 0"
          :value="done"
          :max="total"
        />
      </div>
      <p
        v-else
        class="file-import__note"
      >
        {{ t('cms.texts.file.uploadNote') }}
      </p>
    </div>

    <div
      v-else-if="step === 'review'"
      class="file-import"
    >
      <AdminAlert
        v-for="warning in warnings"
        :key="warning.code"
        tone="warning"
        :title="problemText(warning.code, warning.params)"
      />
      <dl class="file-import__summary">
        <template
          v-for="key in PLAN_ORDER"
          :key="key"
        >
          <div
            v-if="counts[key]"
            class="file-import__count"
            :class="{ 'file-import__count--good': key === 'new' || key === 'replace', 'file-import__count--bad': PROBLEMS.has(key) }"
          >
            <dt>{{ t(`cms.texts.file.status.${key}`) }}</dt>
            <dd>{{ formatCount(counts[key] ?? 0) }}</dd>
          </div>
        </template>
      </dl>

      <AdminSwitch
        v-if="existing > 0"
        v-model="overwrite"
        :label="t('cms.texts.file.overwrite', { count: formatCount(existing) })"
      />

      <div class="file-import__bar">
        <AdminRadioGroup
          v-model="filter"
          :label="t('cms.texts.file.show')"
          inline
          :options="[
            { value: 'problems', label: t('cms.texts.file.showProblems') },
            { value: 'ready', label: t('cms.texts.file.showReady') },
            { value: 'all', label: t('cms.texts.file.showAll') },
          ]"
        />
        <FilePager
          v-model:page="page"
          :total="shown.length"
          :size="PAGE_SIZE"
        />
      </div>

      <div
        v-if="shownPage.length > 0"
        class="file-import__table"
        role="table"
      >
        <div
          v-for="row in shownPage"
          :key="`${row.line}:${row.id}`"
          class="file-import__review-row"
          role="row"
        >
          <span
            class="file-import__line"
            :title="t('cms.texts.file.recordNumber')"
          >{{ row.line }}</span>
          <span class="file-import__field">
            <span class="file-import__context">{{ row.context || row.id || '—' }}</span>
            <code
              v-if="row.id && row.context"
              class="file-import__id"
            >{{ row.id }}</code>
          </span>
          <span
            class="file-import__status"
            :class="{ 'file-import__status--bad': PROBLEMS.has(row.status) }"
          >{{ rowLabel(row) }}</span>
          <span
            v-if="categoryOf(row, overwrite) === 'new' || categoryOf(row, overwrite) === 'replace'"
            class="file-import__texts"
          >
            <span class="file-import__original"><ReviewValue :value="row.original" /></span>
            <span class="file-import__new"><ReviewValue :value="row.value" /></span>
            <span
              v-if="categoryOf(row, overwrite) === 'replace'"
              class="file-import__was"
            >{{ t('cms.texts.file.current') }}: <ReviewValue :value="row.previous" /></span>
          </span>
          <span
            v-else
            class="file-import__texts"
          >
            <span class="file-import__why">{{ why(row) }}</span>
            <span
              v-if="row.status === 'exists'"
              class="file-import__was"
            >{{ t('cms.texts.file.current') }}: <ReviewValue :value="row.previous" /> → <ReviewValue :value="row.value" /></span>
            <span
              v-else-if="row.value !== null && row.status !== 'file'"
              class="file-import__was"
            ><ReviewValue :value="row.value" /></span>
          </span>
        </div>
      </div>
      <p
        v-else
        class="file-import__note"
      >
        {{ t('cms.texts.file.nothingHere') }}
      </p>

      <p class="file-import__note">
        {{ t('cms.texts.file.reviewNote') }}
      </p>
    </div>

    <div
      v-else-if="step === 'applying'"
      class="file-import"
    >
      <div
        class="file-import__progress"
        role="status"
      >
        <span>{{ t('cms.texts.file.applying', { done: formatCount(done), total: formatCount(total), batch: batch, batches: batches }) }}</span>
        <progress
          :value="done"
          :max="Math.max(1, total)"
        />
      </div>
      <p class="file-import__note">
        {{ t('cms.texts.file.applyingNote') }}
      </p>
    </div>

    <div
      v-else
      class="file-import"
    >
      <AdminAlert
        v-if="stoppedMessage"
        tone="danger"
        :title="t('cms.texts.file.stopped', { reason: stoppedMessage })"
      />
      <AdminAlert
        v-if="refreshFailed"
        tone="warning"
        :title="t('cms.texts.file.refreshFailed')"
      />
      <AdminAlert
        v-if="reportCounts.unconfirmed"
        tone="warning"
        :title="t('cms.texts.file.unconfirmed', { count: formatCount(reportCounts.unconfirmed) })"
      />
      <dl class="file-import__summary">
        <template
          v-for="status in REPORT_ORDER"
          :key="status"
        >
          <div
            v-if="reportCounts[status]"
            class="file-import__count"
            :class="{ 'file-import__count--good': status === 'applied', 'file-import__count--bad': status === 'conflict' || status === 'failed' || status === 'not_sent' }"
          >
            <dt>{{ t(`cms.texts.file.status.${status}`) }}</dt>
            <dd>{{ formatCount(reportCounts[status] ?? 0) }}</dd>
          </div>
        </template>
      </dl>
      <div class="file-import__bar">
        <AdminRadioGroup
          v-model="reportFilter"
          :label="t('cms.texts.file.show')"
          inline
          :options="[{ value: 'problems', label: t('cms.texts.file.showProblems') }, { value: 'all', label: t('cms.texts.file.showAll') }]"
        />
        <FilePager
          v-model:page="reportPage"
          :total="reportShown.length"
          :size="PAGE_SIZE"
        />
      </div>
      <div
        v-if="reportPageRows.length > 0"
        class="file-import__table"
        role="table"
      >
        <div
          v-for="row in reportPageRows"
          :key="`${row.line}:${row.status}`"
          class="file-import__report-row"
          role="row"
        >
          <span
            class="file-import__line"
            :title="t('cms.texts.file.recordNumber')"
          >{{ row.line }}</span>
          <span class="file-import__field">
            <span class="file-import__context">{{ contextOf.get(row.line) || row.id || '—' }}</span>
            <code
              v-if="row.id && contextOf.get(row.line)"
              class="file-import__id"
            >{{ row.id }}</code>
          </span>
          <span>{{ t(`cms.texts.file.status.${row.status}`) }}</span>
          <span class="file-import__why">{{ [reasonText(row.reason), detailText(row)].filter(Boolean).join(' — ') }}</span>
        </div>
      </div>
      <p class="file-import__note">
        {{ t('cms.texts.file.completeNote') }}
      </p>
    </div>

    <template #footer>
      <AdminButton
        v-if="step === 'complete'"
        variant="ghost"
        size="md"
        class="file-import__download"
        @click="downloadReport"
      >
        <Icon
          name="lucide:download"
          aria-hidden="true"
        />
        {{ t('cms.texts.file.downloadReport') }}
      </AdminButton>
      <AdminButton
        variant="secondary"
        size="md"
        :disabled="step === 'applying'"
        @click="open = false"
      >
        {{ step === 'complete' ? t('cms.common.close') : t('cms.common.cancel') }}
      </AdminButton>
      <AdminButton
        v-if="step === 'review'"
        variant="primary"
        size="md"
        :disabled="toWrite === 0"
        @click="importFile"
      >
        {{ t('cms.texts.file.importRows', { count: formatCount(toWrite) }) }}
      </AdminButton>
    </template>
  </AdminDialog>
</template>

<style scoped>
.file-import {
  display: grid;
  gap: var(--cms-space-3);
}

.file-import__summary {
  display: flex;
  flex-wrap: wrap;
  gap: var(--cms-space-1) var(--cms-space-5);
  margin: 0;
}

.file-import__count {
  display: flex;
  gap: var(--cms-space-2);
  align-items: baseline;
  font-size: var(--cms-type-body-small-size);
}

.file-import__count dt {
  color: var(--cms-text-secondary);
}

.file-import__count dd {
  margin: 0;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.file-import__count--good dd {
  color: var(--cms-success-text);
}

.file-import__count--bad dd {
  color: var(--cms-destructive-text);
}

.file-import__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--cms-space-3);
}

.file-import__table {
  max-height: 22rem;
  overflow: auto;
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-sm);
}

.file-import__review-row,
.file-import__report-row {
  display: grid;
  gap: var(--cms-space-3);
  padding: 5px var(--cms-space-3);
  border-top: var(--cms-border-width) solid var(--cms-border-subtle);
  font-size: var(--cms-type-body-small-size);
  line-height: var(--cms-type-body-small-line);
}

.file-import__review-row {
  grid-template-columns: 3rem minmax(0, 1fr) 7.5rem minmax(0, 1.9fr);
}

.file-import__report-row {
  grid-template-columns: 3rem minmax(0, 1.2fr) 7.5rem minmax(0, 1.6fr);
}

.file-import__review-row:first-child,
.file-import__report-row:first-child {
  border-top: 0;
}

.file-import__line {
  color: var(--cms-text-tertiary);
  font-variant-numeric: tabular-nums;
}

.file-import__field,
.file-import__texts {
  display: grid;
  gap: 1px;
  min-width: 0;
}

.file-import__context {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-import__id {
  overflow: hidden;
  color: var(--cms-text-tertiary);
  font-size: var(--cms-type-micro-size);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-import__status--bad {
  color: var(--cms-destructive-text);
}

.file-import__original,
.file-import__why {
  color: var(--cms-text-secondary);
}

.file-import__original,
.file-import__new,
.file-import__was {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.file-import__was {
  color: var(--cms-text-tertiary);
}

.file-import__progress {
  display: grid;
  gap: var(--cms-space-2);
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
}

.file-import__progress progress {
  width: 100%;
  height: 6px;
  accent-color: var(--cms-primary);
}

.file-import__note {
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
}

.file-import__download {
  margin-right: auto;
}
</style>
