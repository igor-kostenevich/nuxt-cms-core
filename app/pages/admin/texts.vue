<script setup lang="ts">
import { cmsContent } from '#cms/content'
import { cmsTexts } from '#cms/texts'
import { contentLabel } from '../../admin/content-label'
import { editorUrl } from '../../admin/edit-path'
import { adminErrorKey } from '../../admin/error-key'
import { displayName } from '../../admin/languages'
import { buildTextRows, formatCount, hasText, humanize, rowSources, textName, type TextRow, type TextRowsSources } from '../../admin/texts-rows'
import {
  discardRefused,
  documentStatus,
  duplicateOriginals,
  initialReviewTab,
  navCounter,
  readCollapsedGroups,
  rowNeedsLabel,
  withSectionStarts,
  writeCollapsedGroups,
  type TextsNavGroup,
} from '../../admin/texts-status'
import { useAdminDiscovery } from '../../admin/useAdminDiscovery'
import { useAdminI18n } from '../../admin/useAdminI18n'
import { useAdminLanguages } from '../../admin/useAdminLanguages'
import { targetKey, useAdminTextsScreen } from '../../admin/useAdminTextsScreen'
import { useAdminToast } from '../../admin/useAdminToast'
import type { CmsDiscoveryState } from '../../data/repositories/field-discovery.repository'
import type { CmsTextsDraft, CmsTextsTarget } from '../../data/repositories/texts-documents.repository'
import type { CmsTextsSearchHit } from '../../data/repositories/texts-screen.repository'
import { routePrefix } from '../../editor/entry-route'

// The translation file (010c-4) loads with its dialogs only: CSV and HTML parsers.
const ExportDialog = defineAsyncComponent(() => import('../../components/admin/texts/ExportDialog.vue'))
const ImportDialog = defineAsyncComponent(() => import('../../components/admin/texts/ImportDialog.vue'))

definePageMeta({
  // The Client Project's layouts frame the site, not the admin.
  layout: false,
  middleware: ['cms-auth'],
})

// Texts (010c-3, C-119): every text of the site in one table — pages, site
// texts and the entries of collections — in the original or a translation.
// A text goes into the draft of its document, the same draft Edit Mode saves,
// and is published with "Publish changes". Which texts a document has is the
// server's answer (the write rule); the screen names and orders them. Nothing
// loads the whole site: a document when it is opened, entries 50 at a time.
const { t, locale: adminLocale } = useAdminI18n()
const { can } = usePermissions()
const route = useRoute()
const router = useRouter()
const toasts = useAdminToast()
const { languages, defaultLanguage, ready: languagesReady } = useAdminLanguages()

await languagesReady

const defaultLocale = computed(() => defaultLanguage.value.code)
const locale = computed({
  get: () => {
    const value = route.query.locale
    return typeof value === 'string' && languages.value.some(language => language.code === value)
      ? value
      : defaultLocale.value
  },
  set: (value: string) => {
    void router.replace({ query: { ...route.query, locale: value === defaultLocale.value ? undefined : value } })
  },
})

const types = computed(() => cmsContent.types)
const screen = useAdminTextsScreen({ locale, defaultLocale, types: computed(() => types.value.map(type => type.key)) })
const translating = screen.translating

const canEdit = computed(() => can('pages.edit'))
const canPublish = computed(() => can('pages.publish'))

function languageName(code: string) {
  return displayName(code, adminLocale.value) ?? code
}

const languageOptions = computed(() => languages.value.map(language => ({
  value: language.code,
  label: language.active ? language.nativeName : t('cms.texts.hiddenLanguage', { name: language.nativeName }),
})))

// ── What is open (in the URL: ?doc=page:home, texts:nav, type:post, entry:post:<id>) ──

type Selection =
  | { view: 'page', key: string }
  | { view: 'texts', key: string }
  | { view: 'type', type: string }
  | { view: 'entry', type: string, id: string }

const pageItems = computed(() => {
  const declared = cmsContent.pages.map(page => ({ key: page.key, label: contentLabel(page.label, adminLocale.value) || page.key }))
  const known = new Set(declared.map(page => page.key))
  // Pages only Edit Mode has seen (not in cms.content.ts), when they have fields.
  const others = screen.pages.value
    .filter(page => !known.has(page.key) && page.fields.length > 0)
    .map(page => ({ key: page.key, label: page.key }))
  return [...declared, ...others]
})

const groupItems = computed(() => [...new Set(cmsTexts.map(text => text.key.split('.')[0]!))]
  .map(key => ({ key, label: humanize(key) })))

const typeItems = computed(() => types.value.map(type => ({ key: type.key, label: contentLabel(type.label, adminLocale.value) || type.key })))

const selection = computed<Selection | null>(() => {
  const raw = typeof route.query.doc === 'string' ? route.query.doc : ''
  const [view, a, b] = raw.split(':')

  if (view === 'page' && a) {
    return { view, key: a }
  }

  if (view === 'texts' && a) {
    return { view, key: a }
  }

  if (view === 'type' && a && types.value.some(type => type.key === a)) {
    return { view, type: a }
  }

  if (view === 'entry' && a && b && types.value.some(type => type.key === a)) {
    return { view, type: a, id: b }
  }

  const first = pageItems.value[0]
  return first ? { view: 'page', key: first.key } : null
})

function select(next: Selection, focus?: string) {
  const doc = next.view === 'page' || next.view === 'texts'
    ? `${next.view}:${next.key}`
    : next.view === 'type' ? `type:${next.type}` : `entry:${next.type}:${next.id}`

  focusAddress.value = focus ?? null
  void router.replace({ query: { ...route.query, doc } })
}

function targetOf(value: Selection | null): CmsTextsTarget | null {
  if (!value || value.view === 'type') {
    return null
  }

  return value.view === 'page'
    ? { page: value.key }
    : value.view === 'texts' ? { texts: value.key } : { entry: value.id, type: value.type }
}

function selectionOf(target: CmsTextsTarget): Selection {
  return 'page' in target
    ? { view: 'page', key: target.page }
    : 'texts' in target ? { view: 'texts', key: target.texts } : { view: 'entry', type: target.type, id: target.entry }
}

const openType = computed(() => (selection.value?.view === 'type' || selection.value?.view === 'entry') ? selection.value.type : null)

function openSelection(value: Selection | null) {
  void screen.openDocument(targetOf(value))

  // The list of a type is read each time it is opened: the counters of its entries
  // change with every save, import and publish (the rows stay while it reloads).
  if (value?.view === 'type') {
    void screen.loadEntries(value.type)
  }
}

// Reads happen in the browser only: the server renders the empty table (a read there has no session
// and would put an error into the HTML that the browser then hydrates over).
watch(selection, openSelection)
onMounted(() => openSelection(selection.value))

// ── Counters ─────────────────────────────────────────────────────────

/**
 * Counters are about translation (the original shows none): a check once
 * everything is translated (its exact count in the tooltip), the count while
 * not, "…" while a type is counted; not counted yet: nothing, never 0/0.
 */
function counterOf(kind: 'page' | 'texts' | 'type', key: string) {
  return navCounter(translating.value, screen.counters[`${kind}:${key}`], kind === 'type' && screen.countingTypes.has(key))
}

// ── Groups of the navigation: collapsed in this browser only ─────────

const collapsed = ref(new Set<TextsNavGroup>())

function storage() {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function groupOf(value: Selection | null): TextsNavGroup | null {
  return value?.view === 'page' ? 'pages' : value?.view === 'texts' ? 'texts' : value ? 'types' : null
}

function toggleGroup(group: TextsNavGroup) {
  const next = new Set(collapsed.value)

  if (!next.delete(group)) {
    next.add(group)
  }

  collapsed.value = next
  writeCollapsedGroups(storage(), [...next])
}

/** The group of a document opened from elsewhere (a link, a search hit) shows; not stored. */
function revealGroup(value: Selection | null) {
  const group = groupOf(value)

  if (group && collapsed.value.has(group)) {
    const next = new Set(collapsed.value)
    next.delete(group)
    collapsed.value = next
  }
}

onMounted(() => {
  collapsed.value = new Set(readCollapsedGroups(storage()))

  if (typeof route.query.doc === 'string') {
    revealGroup(selection.value)
  }
})

// ── The open document ────────────────────────────────────────────────

const typeOf = (key: string | null) => types.value.find(type => type.key === key) ?? null

const sources = computed<TextRowsSources>(() => {
  const value = selection.value
  const kind = value?.view === 'page' ? 'page' : value?.view === 'texts' ? 'texts' : value?.view === 'entry' ? 'entry' : null

  return kind
    ? rowSources(
        { kind, pageKey: value?.view === 'page' ? value.key : null, entryType: value?.view === 'entry' ? value.type : null },
        { pages: screen.pages.value, patterns: screen.patterns, texts: cmsTexts, types: types.value, t, label: label => contentLabel(label as never, adminLocale.value) },
      )
    : {}
})

const rows = computed<TextRow[]>(() => (screen.document.value ? buildTextRows(screen.document.value, sources.value) : []))
const onlyUntranslated = ref(false)
// Section headers follow the rows shown: a filtered first row keeps its header over the rest.
const shownRows = computed(() => withSectionStarts(rows.value.filter(row =>
  !onlyUntranslated.value || !translating.value || (row.unit.counted && !hasText(screen.valueOf(row.unit))))))

watch(translating, (value) => {
  if (!value) {
    onlyUntranslated.value = false
  }
})

function rowName(row: TextRow): string {
  return textName(screen.document.value?.kind ?? 'page', row, t)
}

function rowSub(row: TextRow): string | null {
  return screen.document.value?.kind === 'texts' && row.meta.context ? row.unit.address : null
}

/** Originals more than one text of the document has: those rows say their name. */
const duplicates = computed(() => duplicateOriginals(rows.value))

function rowLabelled(row: TextRow): boolean {
  return rowNeedsLabel(screen.document.value?.kind ?? 'page', row, duplicates.value)
}

const documentTitle = computed(() => {
  const value = selection.value

  if (value?.view === 'page') {
    return pageItems.value.find(page => page.key === value.key)?.label ?? value.key
  }

  if (value?.view === 'texts') {
    return groupItems.value.find(group => group.key === value.key)?.label ?? value.key
  }

  if (value?.view === 'entry') {
    return screen.document.value?.title || t('cms.texts.untitled')
  }

  return typeItems.value.find(type => type.key === openType.value)?.label ?? ''
})

/** Where a page or an entry is edited, with its history: Edit Mode or the entry form. */
function documentEditorLink(value: Selection | null) {
  const query = new URLSearchParams()

  if (translating.value) {
    query.set('locale', locale.value)
  }

  if (value?.view === 'page') {
    const declared = cmsContent.pages.find(page => page.key === value.key)
    const known = screen.pages.value.find(page => page.key === value.key)
    return editorUrl(known?.editPath ?? declared?.path ?? null, query)
  }

  if (value?.view === 'entry') {
    const type = typeOf(value.type)

    if (type?.route) {
      const slug = screen.entriesOf(value.type).rows.find(row => row.id === value.id)?.slug
      query.set('entry', value.id)
      return editorUrl(`${routePrefix(type.route)}${slug ?? 'entry'}`, query)
    }

    return `/admin/content/${value.type}?entry=${encodeURIComponent(value.id)}`
  }

  return null
}

const editorLink = computed(() => documentEditorLink(selection.value))

const progress = computed(() => {
  const units = screen.document.value?.units ?? []
  return { total: units.filter(unit => unit.counted).length, translated: units.filter(unit => unit.translated).length, all: units.length }
})

/** A text can be changed here: rights, the document not open in an editor, the schema for site texts and entries. */
const readOnlyReason = computed(() => {
  const current = screen.document.value

  if (!canEdit.value) {
    return t('cms.texts.readOnlyRights')
  }

  if (current?.openInEditor) {
    return current.openBy ? t('cms.texts.openBy', { name: current.openBy }) : t('cms.texts.openInEditorNow')
  }

  if (current && current.kind !== 'page' && screen.schema.value !== 'ready') {
    return t('cms.texts.readOnlySchema')
  }

  return null
})

/**
 * Fields take input: not read only, no Discard / Restore running, and the
 * document on screen is the one asked for (while the next one loads, the old
 * rows are not editable: C-4).
 */
const fieldsDisabled = computed(() => readOnlyReason.value !== null || screen.busy.value || screen.documentLoading.value || !screen.loaded.value)

// ── Focus a text (a search hit) ──────────────────────────────────────

const focusAddress = ref<string | null>(null)
const table = ref<HTMLElement | null>(null)

watch([() => screen.document.value, () => screen.loaded.value, focusAddress], async ([current, shown, address]) => {
  const wanted = targetOf(selection.value)

  // Only once the document asked for is the one on screen: an older one still showing
  // would take the focus request and drop it (C-13).
  if (!current || !address || !shown || !wanted || targetKey(shown.target) !== targetKey(wanted) || shown.locale !== locale.value) {
    return
  }

  await nextTick()
  const row = table.value?.querySelector<HTMLElement>(`[data-address="${CSS.escape(address)}"]`)
  row?.scrollIntoView({ block: 'center' })
  row?.querySelector<HTMLElement>('textarea, [contenteditable="true"]')?.focus()
  focusAddress.value = null
})

// ── Entries of a type ────────────────────────────────────────────────

let entriesTimer: ReturnType<typeof setTimeout> | null = null

function searchEntries(type: string, value: string) {
  screen.entriesOf(type).search = value

  if (entriesTimer) {
    clearTimeout(entriesTimer)
  }

  entriesTimer = setTimeout(() => void screen.loadEntries(type), 300)
}

function toggleArchived(type: string, value: boolean) {
  screen.entriesOf(type).archived = value
  void screen.loadEntries(type)
}

// ── Search ───────────────────────────────────────────────────────────

function hitName(hit: CmsTextsSearchHit) {
  if (hit.kind === 'page') {
    return { name: pageItems.value.find(page => page.key === hit.title)?.label ?? hit.title ?? '', kind: t('cms.texts.kindPage') }
  }

  if (hit.kind === 'texts') {
    return { name: humanize(hit.title ?? ''), kind: t('cms.texts.siteTexts') }
  }

  const type = 'type' in hit.target ? hit.target.type : ''
  return { name: hit.title || t('cms.texts.untitled'), kind: typeItems.value.find(item => item.key === type)?.label ?? type }
}

function openHit(target: CmsTextsTarget, address: string) {
  screen.query.value = ''
  revealGroup(selectionOf(target))
  select(selectionOf(target), address)
}

// ── Field discovery (010c-2, C-123) ──────────────────────────────────

const discovery = useAdminDiscovery()
const scans = ref(new Map<string, CmsDiscoveryState>())
const scanning = computed(() => discovery.progress.value.running)

async function loadScans() {
  const list = await discovery.state()
  scans.value = new Map(list.filter(item => 'page' in item.target).map(item => [(item.target as { page: string }).page, item]))
}

async function afterScan(run: Promise<unknown>) {
  await run
  await Promise.all([screen.loadRegistry(), loadScans()]).catch(() => undefined)
  void screen.reloadDocument()
  void screen.loadCounters(openType.value)
}

const pageScan = computed(() => (selection.value?.view === 'page' ? scans.value.get(selection.value.key) ?? null : null))

function refreshFields() {
  if (selection.value?.view === 'page') {
    void afterScan(discovery.scanPage(selection.value.key))
  }
}

function retryScans() {
  void afterScan(Promise.all(discovery.failures.value.map(failure =>
    'page' in failure.target ? discovery.scanPage(failure.target.page) : discovery.scanType(failure.target.type, { force: true }))))
}

async function pruneUnconfirmed() {
  if (selection.value?.view !== 'page') {
    return
  }

  try {
    const removed = await discovery.prune(selection.value.key)
    toasts.toast(t('cms.texts.discovery.pruned', { count: removed }))
    await afterScan(Promise.resolve())
  } catch (cause) {
    toasts.toast(t(adminErrorKey(cause)), { tone: 'error' })
  }
}

/** The draft of the open document in the drafts list of its language, once that list is this language's answer. */
const openDraft = computed(() => {
  const shown = screen.loaded.value

  if (!shown || shown.locale !== locale.value || screen.draftsStatus.value !== 'ready') {
    return null
  }

  const key = targetKey(shown.target)
  return screen.drafts.value.find(draft => targetKey(draft.target) === key) ?? null
})

/**
 * The draft of this language can be dropped here: the published texts show
 * again. Not offered when the server already refuses it for good (changes from
 * an editor, an entry never published in its original, 019); the server
 * checks every Discard anyway.
 */
const canDiscard = computed(() => Boolean(screen.document.value?.draftUpdatedAt && canEdit.value && !readOnlyReason.value
  && !discardRefused(openDraft.value)))

/** The one status next to the title (019): the save of its texts first, then the document as stored. */
const status = computed(() => {
  const shown = screen.loaded.value
  const key = shown ? targetKey(shown.target) : null
  const wanted = screen.documentTarget.value
  // While another document or language loads, the one still on screen says nothing about it.
  const current = shown && wanted && key === targetKey(wanted) && shown.locale === locale.value

  return documentStatus({
    save: screen.documentSaveState.value,
    document: current ? screen.document.value : null,
    draft: openDraft.value,
    translating: shown ? shown.locale !== defaultLocale.value : translating.value,
  })
})

const STATUS_ICONS: Record<NonNullable<typeof status.value>, string> = {
  published: 'lucide:circle-check',
  draft: 'lucide:circle-dot',
  saving: 'lucide:loader',
  error: 'lucide:circle-alert',
  conflict: 'lucide:circle-alert',
  unpublished: 'lucide:circle-dashed',
  untranslated: 'lucide:circle-dashed',
}

function statusHint(value: NonNullable<typeof status.value>): string | undefined {
  return value === 'published' || value === 'draft' || value === 'unpublished' || value === 'untranslated'
    ? t(`cms.texts.statusHint.${value}`)
    : undefined
}

/** Site texts keep their history here (pages and entries in their editor). */
const canRestore = computed(() => screen.document.value?.kind === 'texts' && canEdit.value && !readOnlyReason.value)

// ── Discard / Restore ────────────────────────────────────────────────

const discardOpen = ref(false)
const discarding = ref(false)

/** Discards the draft of this language of the open document (texts only, C-119). */
async function discard() {
  discarding.value = true

  try {
    const result = await screen.discardOpen()

    if (result?.status === 'discarded') {
      toasts.toast(t('cms.texts.discarded'), { tone: 'success' })
    } else if (result?.reason) {
      toasts.toast(t(`cms.texts.reasons.${result.reason}`), { tone: 'error' })
    }

    discardOpen.value = false
  } catch (cause) {
    if (screen.isUnsavedTexts(cause)) {
      // Back to the table: the marked text is saved first.
      discardOpen.value = false
    }

    toasts.toast(screen.isUnsavedTexts(cause) ? t('cms.texts.unsavedFirst') : t(adminErrorKey(cause)), { tone: 'error' })
  } finally {
    discarding.value = false
  }
}

const restoreOpen = ref(false)
const restoring = ref(false)
const revisions = ref<{ id: string, createdAt: string }[]>([])
const chosenRevision = ref<string | null>(null)
/** The group has a draft in this language: Restore replaces it, after a confirmation. */
const restoreReplaces = computed(() => Boolean(screen.document.value?.draftUpdatedAt))
const restoreConfirmed = ref(false)

async function openRestore() {
  chosenRevision.value = null
  restoreConfirmed.value = false
  revisions.value = []
  restoreOpen.value = true

  try {
    revisions.value = await screen.groupRevisions()
  } catch (cause) {
    toasts.toast(t(adminErrorKey(cause)), { tone: 'error' })
  }
}

function revisionDate(value: string) {
  return new Date(value).toLocaleString(adminLocale.value, { dateStyle: 'medium', timeStyle: 'short' })
}

async function restore() {
  if (!chosenRevision.value || (restoreReplaces.value && !restoreConfirmed.value)) {
    return
  }

  restoring.value = true

  try {
    await screen.restoreGroup(chosenRevision.value, restoreReplaces.value)
    restoreOpen.value = false
    toasts.toast(t('cms.texts.restored'), { tone: 'success' })
  } catch (cause) {
    if (screen.isUnsavedTexts(cause)) {
      restoreOpen.value = false
    }

    toasts.toast(screen.isUnsavedTexts(cause) ? t('cms.texts.unsavedFirst') : t(adminErrorKey(cause)), { tone: 'error' })
  } finally {
    restoring.value = false
  }
}

// Leaving Texts: every pending text is saved first; one that failed or is in conflict asks (S-5).
onBeforeRouteLeave(async (to) => {
  if (to.path === route.path) {
    return true
  }

  const unsaved = await screen.autosave.settle()
  return unsaved.length === 0 || window.confirm(t('cms.texts.leaveUnsaved'))
})

onMounted(async () => {
  await screen.start(openType.value)

  if (canEdit.value) {
    void afterScan(discovery.scanStale()).catch(() => undefined)
  }

  scanOpenType(openType.value)

})

/** Opening a type: its patterns, if missing or from another build (010c-2); then its labels again. */
function scanOpenType(type: string | null) {
  if (type && typeOf(type)?.route && canEdit.value) {
    void discovery.scanType(type).then(() => {
      screen.patterns.delete(type)
      return screen.loadPatterns(type)
    }).catch(() => undefined)
  }
}

watch(openType, scanOpenType)

// ── Review changes: one dialog for every unpublished document (019) ──

const publishOpen = ref(false)
const preparing = ref(false)
const publishing = ref(false)
const chosen = reactive<Record<string, boolean>>({})
const reviewTab = ref<'ready' | 'blocked'>('ready')

// Which drafts the Texts screen can publish is the server's answer (`publishReason`).
const publishable = computed(() => screen.drafts.value.filter(draft => draft.publishReason === null))
const blocked = computed(() => screen.drafts.value.filter(draft => draft.publishReason !== null))
const chosenDrafts = computed(() => publishable.value.filter(draft => chosen[targetKey(draft.target)]))
/** The count is shown only when the list is this language's latest answer (not while it loads or after a failure). */
const draftsKnown = computed(() => screen.draftsStatus.value === 'ready')

const reviewButton = computed(() => draftsKnown.value && screen.drafts.value.length > 0
  ? t('cms.texts.reviewChanges', { count: formatCount(screen.drafts.value.length) })
  : t('cms.texts.reviewChangesNone'))

/** Off only when it is known there is nothing: no drafts and no text still saving into one. */
const reviewDisabled = computed(() => draftsKnown.value && screen.drafts.value.length === 0 && screen.saveState.value === 'saved')

const allChosen = computed({
  get: () => publishable.value.length > 0 && chosenDrafts.value.length === publishable.value.length,
  set: (value: boolean) => {
    for (const draft of publishable.value) {
      chosen[targetKey(draft.target)] = value
    }
  },
})

const someChosen = computed(() => chosenDrafts.value.length > 0 && chosenDrafts.value.length < publishable.value.length)

/** The editor of a draft this screen cannot publish; site texts have none. */
function draftEditorLink(draft: CmsTextsDraft) {
  if ('page' in draft.target) {
    return documentEditorLink({ view: 'page', key: draft.target.page })
  }

  return 'entry' in draft.target && draft.entryType
    ? documentEditorLink({ view: 'entry', type: draft.entryType, id: draft.target.entry })
    : null
}

function draftLabel(draft: CmsTextsDraft) {
  if (draft.kind === 'texts') {
    return humanize(draft.label ?? '')
  }

  if (draft.kind === 'page') {
    return pageItems.value.find(page => 'page' in draft.target && page.key === draft.target.page)?.label ?? draft.label ?? ''
  }

  return draft.label || t('cms.texts.untitled')
}

function draftKind(draft: CmsTextsDraft) {
  return draft.kind === 'entry'
    ? typeItems.value.find(type => type.key === draft.entryType)?.label ?? draft.entryType
    : draft.kind === 'page' ? t('cms.texts.kindPage') : t('cms.texts.siteTexts')
}

/**
 * Opens the dialog once every text is saved: the active field is blurred, the
 * autosave settles, the drafts reload. A text that failed or is in conflict
 * stops here, so Publish never goes out without it.
 */
async function openReview() {
  preparing.value = true

  try {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }

    const unsaved = await screen.settle()

    if (unsaved.length > 0) {
      toasts.toast(t('cms.texts.unsaved'), { tone: 'error' })
      return
    }

    if (screen.drafts.value.length === 0) {
      toasts.toast(t('cms.texts.nothingToPublish'))
      return
    }

    for (const key of Object.keys(chosen)) {
      Reflect.deleteProperty(chosen, key)
    }

    // Every document that can be published is chosen at first.
    for (const draft of publishable.value) {
      chosen[targetKey(draft.target)] = true
    }

    reviewTab.value = initialReviewTab(publishable.value.length, blocked.value.length)
    publishOpen.value = true
  } catch (cause) {
    toasts.toast(t(adminErrorKey(cause)), { tone: 'error' })
  } finally {
    preparing.value = false
  }
}

// The lists change under the open dialog (a publish, a refresh): a tab left empty gives way to the other.
watch([() => publishable.value.length, () => blocked.value.length], ([ready, other]) => {
  if ((reviewTab.value === 'ready' && ready === 0 && other > 0) || (reviewTab.value === 'blocked' && other === 0)) {
    reviewTab.value = initialReviewTab(ready, other)
  }
})

/** Arrow keys move between the two tabs (the WAI-ARIA tabs pattern). */
function onTabKey(event: KeyboardEvent) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') {
    return
  }

  event.preventDefault()
  reviewTab.value = reviewTab.value === 'ready' ? 'blocked' : 'ready'
  void nextTick(() => document.getElementById(`texts-review-tab-${reviewTab.value}`)?.focus())
}

async function publish() {
  const list = chosenDrafts.value

  if (list.length === 0) {
    return
  }

  publishing.value = true

  try {
    const results = await screen.publish(list)
    const published = results.filter(result => result.status === 'published').length
    const skipped = results
      .filter(result => result.status === 'skipped')
      .map(result => draftLabel(list.find(draft => targetKey(draft.target) === targetKey(result.target)) ?? list[0]!))

    publishOpen.value = false

    if (screen.refreshFailed.value) {
      toasts.toast(t('cms.texts.refreshFailed'), { tone: 'error' })
    }

    toasts.toast(skipped.length > 0
      ? t('cms.texts.publishedSkipped', { published, skipped: skipped.join(', ') })
      : t('cms.texts.published', { published, name: languageName(locale.value) }),
    { tone: skipped.length > 0 ? 'neutral' : 'success' })
  } catch (cause) {
    toasts.toast(t(adminErrorKey(cause)), { tone: 'error' })
  } finally {
    publishing.value = false
  }
}

// ── Translation file (010c-4) ────────────────────────────────────────

const exportOpen = ref(false)
const importOpen = ref(false)
/** Languages a file translates into: every language but the original. */
const translationLanguages = computed(() => languages.value
  .filter(language => language.code !== defaultLocale.value)
  .map(language => ({ code: language.code, name: languageName(language.code) })))

// No Field column (019): the original and the translation share the width; the original is one column.
/**
 * A clean import: the screen shows the language imported into, and a toast
 * leads to Review changes (an import with anything to look at keeps its report).
 */
function onImported(result: { locale: string, count: number }) {
  if (result.locale !== locale.value) {
    locale.value = result.locale
  }

  const name = languageName(result.locale)

  if (result.count === 0) {
    toasts.toast(t('cms.texts.file.importedNone', { name }))
    return
  }

  toasts.toast(t('cms.texts.file.imported', { count: formatCount(result.count), name }), {
    tone: 'success',
    action: canPublish.value ? { label: t('cms.texts.reviewChangesNone'), run: () => void openReview() } : undefined,
  })
}

const columns = computed(() => translating.value ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 1fr)')

const rowKey = (row: TextRow) => screen.keyOf(row.unit) ?? ''
</script>

<template>
  <AdminShell :title="t('cms.shell.nav.texts')">
    <div
      class="texts"
      :style="{ '--texts-columns': columns }"
    >
      <div class="texts__toolbar">
        <div class="texts__find">
          <AdminSelect
            v-model="locale"
            class="texts__language"
            :options="languageOptions"
            :label="t('cms.texts.language')"
            label-placement="hidden"
            size="sm"
          />
          <div class="texts__search">
            <AdminInput
              v-model="screen.query.value"
              :label="t('cms.texts.searchPlaceholder')"
              hide-label
              size="sm"
              type="search"
              :placeholder="t('cms.texts.searchPlaceholder')"
              @keydown.esc="screen.query.value = ''"
            >
              <template #leading>
                <Icon
                  name="lucide:search"
                  aria-hidden="true"
                />
              </template>
            </AdminInput>
          </div>
        </div>
        <div class="texts__actions">
          <template v-if="canEdit && translationLanguages.length > 0">
            <AdminButton
              variant="ghost"
              size="sm"
              @click="exportOpen = true"
            >
              <Icon
                name="lucide:download"
                aria-hidden="true"
              />
              {{ t('cms.texts.file.export') }}
            </AdminButton>
            <AdminButton
              variant="ghost"
              size="sm"
              @click="importOpen = true"
            >
              <Icon
                name="lucide:upload"
                aria-hidden="true"
              />
              {{ t('cms.texts.file.import') }}
            </AdminButton>
          </template>
          <template v-if="canPublish">
            <span
              v-if="canEdit && translationLanguages.length > 0"
              class="texts__divider"
              aria-hidden="true"
            />
            <AdminButton
              class="texts__release"
              variant="primary"
              size="sm"
              :disabled="reviewDisabled"
              :loading="preparing"
              @click="openReview"
            >
              {{ reviewButton }}
            </AdminButton>
          </template>
        </div>
      </div>

      <AdminAlert
        v-if="screen.startError.value"
        tone="danger"
        :title="t(adminErrorKey(screen.startError.value))"
      >
        <template #action>
          <button
            type="button"
            class="texts__link"
            @click="screen.start(openType)"
          >
            {{ t('cms.texts.retry') }}
          </button>
        </template>
      </AdminAlert>

      <AdminAlert
        v-if="screen.schema.value === 'unavailable' || screen.schema.value === 'stale' || discovery.staleBuild.value"
        tone="warning"
        :title="screen.schema.value === 'stale' || discovery.staleBuild.value ? t('cms.texts.schemaStale') : t('cms.texts.schemaUnavailable')"
      />

      <div class="texts__layout">
        <nav
          class="texts-nav"
          :aria-label="t('cms.texts.groups')"
        >
          <template v-if="true">
            <h3 class="texts-nav__title">
              <button
                type="button"
                class="texts-nav__toggle"
                :aria-expanded="!collapsed.has('pages')"
                aria-controls="texts-nav-pages"
                @click="toggleGroup('pages')"
              >
                <Icon
                  :name="collapsed.has('pages') ? 'lucide:chevron-right' : 'lucide:chevron-down'"
                  aria-hidden="true"
                />
                {{ t('cms.texts.pages') }}
              </button>
            </h3>
            <div
              v-show="!collapsed.has('pages')"
              id="texts-nav-pages"
              class="texts-nav__group"
            >
              <button
                v-for="item in pageItems"
                :key="item.key"
                type="button"
                class="texts-nav__item"
                :aria-current="selection?.view === 'page' && selection.key === item.key ? 'true' : undefined"
                @click="select({ view: 'page', key: item.key })"
              >
                <span class="texts-nav__name">{{ item.label }}</span>
                <AdminTextsNavCount :counter="counterOf('page', item.key)" />
              </button>
            </div>
          </template>

          <template v-if="true">
            <h3 class="texts-nav__title">
              <button
                type="button"
                class="texts-nav__toggle"
                :aria-expanded="!collapsed.has('texts')"
                aria-controls="texts-nav-texts"
                @click="toggleGroup('texts')"
              >
                <Icon
                  :name="collapsed.has('texts') ? 'lucide:chevron-right' : 'lucide:chevron-down'"
                  aria-hidden="true"
                />
                {{ t('cms.texts.siteTexts') }}
              </button>
            </h3>
            <div
              v-show="!collapsed.has('texts')"
              id="texts-nav-texts"
              class="texts-nav__group"
            >
              <button
                v-for="item in groupItems"
                :key="item.key"
                type="button"
                class="texts-nav__item"
                :aria-current="selection?.view === 'texts' && selection.key === item.key ? 'true' : undefined"
                @click="select({ view: 'texts', key: item.key })"
              >
                <span class="texts-nav__name">{{ item.label }}</span>
                <AdminTextsNavCount :counter="counterOf('texts', item.key)" />
              </button>
            </div>
          </template>

          <template v-if="typeItems.length > 0">
            <h3 class="texts-nav__title">
              <button
                type="button"
                class="texts-nav__toggle"
                :aria-expanded="!collapsed.has('types')"
                aria-controls="texts-nav-types"
                @click="toggleGroup('types')"
              >
                <Icon
                  :name="collapsed.has('types') ? 'lucide:chevron-right' : 'lucide:chevron-down'"
                  aria-hidden="true"
                />
                {{ t('cms.texts.collections') }}
              </button>
            </h3>
            <div
              v-show="!collapsed.has('types')"
              id="texts-nav-types"
              class="texts-nav__group"
            >
              <button
                v-for="item in typeItems"
                :key="item.key"
                type="button"
                class="texts-nav__item"
                :aria-current="openType === item.key ? 'true' : undefined"
                @click="select({ view: 'type', type: item.key })"
              >
                <span class="texts-nav__name">{{ item.label }}</span>
                <AdminTextsNavCount :counter="counterOf('type', item.key)" />
              </button>
            </div>
          </template>

          <p
            v-if="scanning || discovery.failures.value.length > 0"
            class="texts-nav__discovery"
            role="status"
          >
            <template v-if="scanning">
              {{ t('cms.texts.discovery.progress', { done: discovery.progress.value.done, total: discovery.progress.value.total }) }}
            </template>
            <template v-else>
              {{ t('cms.texts.discovery.failed', { count: discovery.failures.value.length }) }}
              <button
                type="button"
                class="texts__link"
                @click="retryScans"
              >
                {{ t('cms.texts.discovery.retry') }}
              </button>
            </template>
          </p>
        </nav>

        <main class="texts__main">
          <AdminTextsSearch
            v-if="screen.searchActive.value"
            :hits="screen.hits.value"
            :total="screen.hitsTotal.value"
            :loading="screen.searching.value"
            :error="screen.searchError.value"
            :translating="translating"
            :query="screen.query.value"
            :document-name="hitName"
            @open="openHit"
            @more="screen.loadMoreHits"
            @retry="screen.retrySearch"
          />

          <AdminAlert
            v-else-if="selection && selection.view !== 'page' && screen.schemaBlocked.value"
            tone="warning"
            :title="screen.schema.value === 'stale' ? t('cms.texts.schemaBlockedStale') : t('cms.texts.schemaBlocked')"
          />

          <template v-else-if="selection?.view === 'type'">
            <header class="texts-doc__head">
              <h2 class="texts-doc__title">
                {{ documentTitle }}
              </h2>
            </header>
            <AdminTextsEntries
              :rows="screen.entriesOf(selection.type).rows"
              :total="screen.entriesOf(selection.type).total"
              :loading="screen.entriesOf(selection.type).loading"
              :error="screen.entriesOf(selection.type).error"
              :translating="translating"
              :search="screen.entriesOf(selection.type).search"
              :archived="screen.entriesOf(selection.type).archived"
              @update:search="searchEntries(selection.type, $event)"
              @update:archived="toggleArchived(selection.type, $event)"
              @more="screen.loadEntries(selection.type, true)"
              @retry="screen.loadEntries(selection.type)"
              @open="select({ view: 'entry', type: selection.type, id: $event })"
            />
          </template>

          <template v-else-if="selection">
            <button
              v-if="selection.view === 'entry'"
              type="button"
              class="texts__link texts__back"
              @click="select({ view: 'type', type: selection.type })"
            >
              <Icon
                name="lucide:arrow-left"
                aria-hidden="true"
              />
              {{ typeItems.find(item => item.key === openType)?.label }}
            </button>

            <header class="texts-doc__head">
              <div class="texts-doc__heading">
                <h2
                  class="texts-doc__title texts-doc__title--clamp"
                  :title="documentTitle"
                >
                  {{ documentTitle }}
                </h2>
                <span
                  class="texts-doc__status"
                  :class="status ? `texts-doc__status--${status}` : undefined"
                  role="status"
                  :title="status ? statusHint(status) : undefined"
                >
                  <template v-if="status">
                    <Icon
                      :name="STATUS_ICONS[status]"
                      aria-hidden="true"
                    />
                    {{ t(`cms.texts.status.${status}`) }}
                    <button
                      v-if="status === 'error' && screen.documentRetryable.value"
                      type="button"
                      class="texts__link"
                      @click="screen.retryFailed"
                    >
                      {{ t('cms.texts.retry') }}
                    </button>
                  </template>
                </span>
              </div>
              <div class="texts-doc__tools">
                <button
                  v-if="canDiscard"
                  type="button"
                  class="texts__link"
                  @click="discardOpen = true"
                >
                  <Icon
                    name="lucide:undo-2"
                    aria-hidden="true"
                  />
                  {{ t('cms.texts.discard') }}
                </button>
                <button
                  v-if="canRestore"
                  type="button"
                  class="texts__link"
                  @click="openRestore"
                >
                  <Icon
                    name="lucide:history"
                    aria-hidden="true"
                  />
                  {{ t('cms.texts.history') }}
                </button>
                <a
                  v-if="editorLink"
                  :href="editorLink"
                  :title="t('cms.texts.editModeHint')"
                  class="texts__link"
                >
                  <Icon
                    name="lucide:square-arrow-out-up-right"
                    aria-hidden="true"
                  />
                  {{ t('cms.texts.editMode') }}
                </a>
              </div>
            </header>

            <div class="texts-doc__meta">
              <span class="texts-doc__progress">
                {{ translating
                  ? t('cms.texts.progressLine', { translated: formatCount(progress.translated), total: formatCount(progress.total) })
                  : t('cms.texts.countLine', { count: formatCount(progress.all) }) }}
              </span>
              <AdminCheckbox
                v-if="translating"
                v-model="onlyUntranslated"
                :label="t('cms.texts.untranslatedOnly')"
              />
            </div>

            <p
              v-if="pageScan?.error"
              class="texts-doc__note"
            >
              {{ t('cms.texts.discovery.pageFailed', { reason: t(`cms.texts.discovery.reasons.${pageScan.error}`) }) }}
              <button
                v-if="canEdit"
                type="button"
                class="texts__link"
                @click="refreshFields"
              >
                {{ t('cms.texts.discovery.retry') }}
              </button>
            </p>
            <p
              v-if="(pageScan?.unconfirmed ?? 0) > 0"
              class="texts-doc__note"
            >
              {{ t('cms.texts.discovery.unconfirmed', { count: pageScan?.unconfirmed ?? 0 }) }}
              <button
                v-if="canEdit"
                type="button"
                class="texts__link"
                @click="pruneUnconfirmed"
              >
                {{ t('cms.texts.discovery.prune') }}
              </button>
            </p>
            <p
              v-if="readOnlyReason"
              class="texts-doc__note texts-doc__note--warning"
            >
              {{ readOnlyReason }}
            </p>

            <AdminAlert
              v-if="screen.documentError.value"
              tone="danger"
              :title="t(adminErrorKey(screen.documentError.value))"
            />

            <div
              v-else
              ref="table"
              class="texts-table"
              role="table"
              :aria-busy="screen.documentLoading.value || undefined"
            >
              <div
                v-if="translating"
                class="texts-table__head"
                role="row"
              >
                <span role="columnheader">{{ languageName(defaultLocale) }}</span>
                <span role="columnheader">{{ languageName(locale) }}</span>
              </div>

              <template
                v-for="row in shownRows"
                :key="rowKey(row)"
              >
                <div
                  v-if="row.sectionStart"
                  class="texts-table__section"
                  role="row"
                >
                  {{ row.sectionStart }}
                </div>
                <AdminTextsRow
                  role="row"
                  :data-address="row.unit.address"
                  :unit="row.unit"
                  :meta="row.meta"
                  :name="rowName(row)"
                  :labelled="rowLabelled(row)"
                  :sub="rowSub(row)"
                  :translating="translating"
                  :value="screen.valueOf(row.unit)"
                  :state="screen.stateOf(row.unit)"
                  :disabled="fieldsDisabled"
                  @change="screen.change(row.unit, $event)"
                  @flush="screen.flush(row.unit)"
                  @accept="screen.autosave.accept(rowKey(row))"
                  @overwrite="screen.autosave.overwrite(rowKey(row))"
                />
              </template>

              <p
                v-if="!screen.documentLoading.value && shownRows.length === 0"
                class="texts-table__empty"
              >
                {{ onlyUntranslated && rows.length > 0
                  ? t('cms.texts.allTranslated')
                  : selection.view === 'page' && scanning ? t('cms.texts.discovery.scanning') : t('cms.texts.noTexts') }}
              </p>
            </div>

            <p class="texts__hint">
              {{ t('cms.texts.autosaveHint') }}
            </p>
          </template>
        </main>
      </div>
    </div>

    <ExportDialog
      v-if="exportOpen"
      v-model:open="exportOpen"
      :languages="translationLanguages"
      :original-name="languageName(defaultLocale)"
      :initial-locale="translating ? locale : null"
      :pages="pageItems"
      :groups="groupItems"
      :types="typeItems"
      :screen="screen"
      :discovery="discovery"
    />
    <ImportDialog
      v-if="importOpen"
      v-model:open="importOpen"
      :languages="translationLanguages"
      :screen="screen"
      :discovery="discovery"
      @imported="onImported"
    />

    <AdminDialog
      v-model:open="discardOpen"
      :title="t('cms.texts.discardTitle', { name: documentTitle, language: languageName(locale) })"
    >
      <p class="texts-dialog__text">
        {{ t('cms.texts.discardText') }}
      </p>
      <template #footer>
        <AdminButton
          variant="secondary"
          size="md"
          @click="discardOpen = false"
        >
          {{ t('cms.common.cancel') }}
        </AdminButton>
        <AdminButton
          variant="destructive"
          size="md"
          :loading="discarding"
          @click="discard"
        >
          {{ t('cms.texts.discard') }}
        </AdminButton>
      </template>
    </AdminDialog>

    <AdminDialog
      v-model:open="restoreOpen"
      :title="t('cms.texts.restoreTitle', { name: documentTitle, language: languageName(locale) })"
    >
      <p class="texts-dialog__text">
        {{ t('cms.texts.restoreText') }}
      </p>
      <p
        v-if="revisions.length === 0"
        class="texts-dialog__text"
      >
        {{ t('cms.texts.noRevisions') }}
      </p>
      <AdminRadioGroup
        v-else
        v-model="chosenRevision"
        :label="t('cms.texts.restoreChoose')"
        :options="revisions.map(revision => ({ value: revision.id, label: revisionDate(revision.createdAt) }))"
      />
      <AdminCheckbox
        v-if="restoreReplaces && revisions.length > 0"
        v-model="restoreConfirmed"
        class="texts-dialog__confirm"
        :label="t('cms.texts.restoreReplaces')"
      />
      <template #footer>
        <AdminButton
          variant="secondary"
          size="md"
          @click="restoreOpen = false"
        >
          {{ t('cms.common.cancel') }}
        </AdminButton>
        <AdminButton
          variant="primary"
          size="md"
          :disabled="!chosenRevision || (restoreReplaces && !restoreConfirmed)"
          :loading="restoring"
          @click="restore"
        >
          {{ t('cms.texts.restoreToDraft') }}
        </AdminButton>
      </template>
    </AdminDialog>

    <AdminDialog
      v-model:open="publishOpen"
      :title="t('cms.texts.unpublishedTitle')"
    >
      <div class="review">
        <div class="review__top">
          <p class="review__summary">
            {{ t('cms.texts.unpublishedSummary', { language: languageName(locale), count: formatCount(screen.drafts.value.length) }) }}
          </p>
          <div
            v-if="publishable.length > 0 && blocked.length > 0"
            class="review__tabs"
            role="tablist"
            :aria-label="t('cms.texts.tabs')"
            @keydown="onTabKey"
          >
            <button
              v-for="tab in (['ready', 'blocked'] as const)"
              :id="`texts-review-tab-${tab}`"
              :key="tab"
              type="button"
              role="tab"
              class="review__tab"
              :aria-selected="reviewTab === tab"
              :tabindex="reviewTab === tab ? 0 : -1"
              :aria-controls="`texts-review-panel-${tab}`"
              @click="reviewTab = tab"
            >
              {{ tab === 'ready' ? t('cms.texts.tabReady', { count: publishable.length }) : t('cms.texts.tabBlocked', { count: blocked.length }) }}
            </button>
          </div>
          <p
            v-else
            class="review__heading"
          >
            {{ publishable.length > 0 ? t('cms.texts.tabReady', { count: publishable.length }) : t('cms.texts.tabBlocked', { count: blocked.length }) }}
          </p>
          <div
            v-if="reviewTab === 'ready' && publishable.length > 1"
            class="review__select"
          >
            <AdminCheckbox
              v-model="allChosen"
              :indeterminate="someChosen"
              :label="t('cms.texts.selectAll')"
            />
            <span class="review__count">{{ t('cms.texts.selectedCount', { count: chosenDrafts.length, total: publishable.length }) }}</span>
          </div>
          <p
            v-if="reviewTab === 'blocked'"
            class="review__note"
          >
            {{ t('cms.texts.blockedNote') }}
          </p>
        </div>

        <ul
          v-show="reviewTab === 'ready'"
          id="texts-review-panel-ready"
          class="review__list"
          :role="publishable.length > 0 && blocked.length > 0 ? 'tabpanel' : undefined"
          :aria-labelledby="publishable.length > 0 && blocked.length > 0 ? 'texts-review-tab-ready' : undefined"
        >
          <li
            v-for="draft in publishable"
            :key="targetKey(draft.target)"
            class="review__item"
          >
            <label class="review__choice">
              <input
                v-model="chosen[targetKey(draft.target)]"
                type="checkbox"
              >
              <span class="review__doc">
                <span
                  class="review__name"
                  :title="draftLabel(draft)"
                >{{ draftLabel(draft) }}</span>
                <span class="review__kind">{{ draftKind(draft) }}</span>
              </span>
            </label>
          </li>
        </ul>

        <ul
          v-show="reviewTab === 'blocked'"
          id="texts-review-panel-blocked"
          class="review__list"
          :role="publishable.length > 0 && blocked.length > 0 ? 'tabpanel' : undefined"
          :aria-labelledby="publishable.length > 0 && blocked.length > 0 ? 'texts-review-tab-blocked' : undefined"
        >
          <li
            v-for="draft in blocked"
            :key="targetKey(draft.target)"
            class="review__item"
          >
            <span class="review__doc">
              <span
                class="review__name"
                :title="draftLabel(draft)"
              >{{ draftLabel(draft) }}</span>
              <span class="review__kind">
                {{ draftKind(draft) }} ·
                <span class="review__reason">{{ t(`cms.texts.blockedReasons.${draft.publishReason}`) }}</span>
              </span>
            </span>
            <a
              v-if="draftEditorLink(draft)"
              :href="draftEditorLink(draft)!"
              :aria-label="`${t('cms.texts.openEditor')}: ${draftLabel(draft)}`"
              class="texts__link review__open"
            >
              {{ t('cms.texts.openEditor') }}
            </a>
          </li>
        </ul>
      </div>
      <template #footer>
        <AdminButton
          variant="secondary"
          size="md"
          @click="publishOpen = false"
        >
          {{ reviewTab === 'ready' ? t('cms.common.cancel') : t('cms.common.close') }}
        </AdminButton>
        <AdminButton
          v-if="reviewTab === 'ready' && publishable.length > 0"
          variant="primary"
          size="md"
          :disabled="chosenDrafts.length === 0"
          :loading="publishing"
          @click="publish"
        >
          {{ chosenDrafts.length > 0 ? t('cms.texts.publishChosen', { count: chosenDrafts.length }) : t('cms.texts.publishNone') }}
        </AdminButton>
      </template>
    </AdminDialog>
  </AdminShell>
</template>

<style scoped>
.texts {
  display: grid;
  gap: var(--cms-space-3);
}

.texts__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--cms-space-3);
  padding-bottom: var(--cms-space-3);
  border-bottom: var(--cms-border-width) solid var(--cms-border);
}

/* The language and the search read as one control: what is searched, and where. */
.texts__find {
  display: flex;
  flex: 1 1 22rem;
  max-width: 32rem;
  min-width: 0;
}

.texts__language {
  flex: none;
  width: 11rem;
}

.texts__language :deep(.admin-select__trigger) {
  border-start-end-radius: 0;
  border-end-end-radius: 0;
}

.texts__search {
  flex: 1;
  min-width: 0;
  margin-inline-start: calc(-1 * var(--cms-border-width));
}

.texts__search :deep(.admin-input__control) {
  border-start-start-radius: 0;
  border-end-start-radius: 0;
}

/* The focused half draws its border over the shared edge. */
.texts__language:focus-within,
.texts__search:focus-within {
  position: relative;
  z-index: 1;
}

.texts__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--cms-space-2);
  margin-inline-start: auto;
}

.texts__divider {
  align-self: stretch;
  border-inline-start: var(--cms-border-width) solid var(--cms-border);
}

/* On a narrow screen the two groups are two rows: nothing to divide. */
@media (max-width: 600px) {
  .texts__divider {
    flex-basis: 100%;
    border-inline-start: 0;
  }
}

/* Room for a count, so it does not move the toolbar when it arrives. */
.texts__release {
  min-width: 10.5rem;
  font-variant-numeric: tabular-nums;
}

.texts__layout {
  display: grid;
  grid-template-columns: 13rem minmax(0, 1fr);
  gap: var(--cms-space-5);
  align-items: start;
}

.texts__main {
  display: grid;
  gap: var(--cms-space-2);
  min-width: 0;
}

.texts__link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--cms-primary);
  font: inherit;
  font-size: var(--cms-type-body-small-size);
  text-decoration: none;
  cursor: pointer;
}

.texts__link:hover {
  text-decoration: underline;
}

.texts__back {
  justify-self: start;
}

.texts__hint {
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-helper-size);
}

.texts-nav {
  position: sticky;
  top: 0;
  display: grid;
  gap: 1px;
}

.texts-nav__title {
  margin: var(--cms-space-3) 0 var(--cms-space-1);
}

.texts-nav__title:first-child {
  margin-top: 0;
}

/* The heading of a group shows or hides it (in this browser only). */
.texts-nav__toggle {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  padding: 2px var(--cms-space-2) 2px 4px;
  border: 0;
  border-radius: var(--cms-radius-sm);
  background: none;
  color: var(--cms-text-tertiary);
  font: inherit;
  font-size: var(--cms-type-micro-size);
  font-weight: 600;
  letter-spacing: 0.06em;
  text-align: left;
  text-transform: uppercase;
  cursor: pointer;
}

.texts-nav__toggle:hover {
  color: var(--cms-text-secondary);
}

.texts-nav__toggle:focus-visible {
  outline: none;
  box-shadow: var(--cms-focus-ring);
}

.texts-nav__group {
  display: grid;
  gap: 1px;
}

.texts-nav__item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--cms-space-2);
  padding: 5px var(--cms-space-2);
  border: 0;
  border-radius: var(--cms-radius-sm);
  background: none;
  color: var(--cms-foreground);
  font: inherit;
  font-size: var(--cms-type-body-small-size);
  text-align: left;
  cursor: pointer;
}

.texts-nav__item:hover {
  background: var(--cms-surface-hover);
}

.texts-nav__item:focus-visible {
  outline: none;
  box-shadow: var(--cms-focus-ring);
}

.texts-nav__item[aria-current='true'] {
  background: var(--cms-surface-selected);
  font-weight: 600;
}

.texts-nav__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.texts-nav__discovery {
  margin: var(--cms-space-3) 0 0;
  padding: 0 var(--cms-space-2);
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-helper-size);
}

.texts-doc__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--cms-space-3);
}

.texts-doc__title {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  font-size: var(--cms-type-h3-size, 1.125rem);
  font-weight: 600;
  line-height: 1.3;
}

.texts-doc__tools {
  display: flex;
  flex: none;
  align-items: center;
  white-space: nowrap;
  gap: var(--cms-space-3);
}

.texts-doc__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--cms-space-2) var(--cms-space-5);
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
}

.texts-doc__heading {
  display: flex;
  flex: 1 1 auto;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--cms-space-1) var(--cms-space-3);
  min-width: 0;
}

/* A long name: two lines at most (the whole of it in the tooltip); the actions keep their size. */
.texts-doc__title--clamp {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}

.texts-doc__status {
  flex: none;
}

/* Narrow: the actions go under the name instead of squeezing it. */
@media (max-width: 640px) {
  .texts-doc__head {
    flex-wrap: wrap;
  }
}

.texts-doc__status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
}

.texts-doc__status--published {
  color: var(--cms-success-text);
}

.texts-doc__status--draft {
  color: var(--cms-warning);
}

.texts-doc__status--error,
.texts-doc__status--conflict {
  color: var(--cms-destructive-text);
}

.texts-doc__progress {
  font-variant-numeric: tabular-nums;
}

.texts-dialog__text {
  margin: 0 0 var(--cms-space-3);
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
}

.texts-dialog__confirm {
  margin-top: var(--cms-space-3);
}

.texts-doc__note {
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-helper-size);
}

.texts-doc__note--warning {
  color: var(--cms-warning);
}

.texts-table {
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-sm);
  background: var(--cms-card);
}

.texts-table__head {
  position: sticky;
  top: 0;
  z-index: 2;
  border-radius: var(--cms-radius-sm) var(--cms-radius-sm) 0 0;
  background: var(--cms-card);
  box-shadow: 0 var(--cms-border-width) 0 var(--cms-border-subtle);
  display: grid;
  grid-template-columns: var(--texts-columns);
  gap: var(--cms-space-4);
  padding: var(--cms-space-2) var(--cms-space-3);
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-label-size);
  font-weight: var(--cms-type-label-weight);
}

.texts-table__section {
  padding: 6px var(--cms-space-3);
  border-top: var(--cms-border-width) solid var(--cms-border);
  background: var(--cms-surface-secondary);
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-micro-size);
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.texts-table__empty {
  margin: 0;
  padding: var(--cms-space-4) var(--cms-space-3);
  border-top: var(--cms-border-width) solid var(--cms-border-subtle);
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
}

/* Unpublished changes: the top (summary, tabs, Select all) stays while the list scrolls. */
.review__top {
  position: sticky;
  top: calc(-1 * var(--cms-space-5));
  z-index: 1;
  display: grid;
  gap: var(--cms-space-2);
  margin: calc(-1 * var(--cms-space-5)) calc(-1 * var(--cms-space-5)) 0;
  padding: var(--cms-space-4) var(--cms-space-5) var(--cms-space-2);
  border-bottom: var(--cms-border-width) solid var(--cms-border-subtle);
  background: var(--cms-card);
}

.review__summary {
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
}

.review__tabs {
  display: flex;
  gap: var(--cms-space-4);
  border-bottom: var(--cms-border-width) solid var(--cms-border);
}

.review__tab {
  margin-bottom: calc(-1 * var(--cms-border-width));
  padding: var(--cms-space-1) 0 var(--cms-space-2);
  border: 0;
  border-bottom: 2px solid transparent;
  background: none;
  color: var(--cms-text-secondary);
  font: inherit;
  font-size: var(--cms-type-body-small-size);
  font-weight: 500;
  cursor: pointer;
}

.review__tab:hover {
  color: var(--cms-foreground);
}

.review__tab[aria-selected='true'] {
  border-bottom-color: var(--cms-primary);
  color: var(--cms-foreground);
}

.review__tab:focus-visible {
  outline: none;
  box-shadow: var(--cms-focus-ring);
}

.review__heading {
  margin: 0;
  font-size: var(--cms-type-body-small-size);
  font-weight: 600;
}

.review__select {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--cms-space-3);
}

.review__count,
.review__note {
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-helper-size);
}

.review__note {
  margin: 0;
}

.review__list {
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;
}

.review__item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--cms-space-3);
  padding: 6px 0;
}

.review__item + .review__item {
  border-top: var(--cms-border-width) solid var(--cms-border-subtle);
}

.review__choice {
  display: flex;
  flex: 1;
  align-items: center;
  gap: var(--cms-space-2);
  min-width: 0;
  cursor: pointer;
}

.review__choice input {
  flex: none;
  accent-color: var(--cms-primary);
}

.review__doc {
  display: grid;
  min-width: 0;
  font-size: var(--cms-type-body-small-size);
}

/* A long name: two lines at most, the whole of it on hover and for assistive technology. */
.review__name {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow-wrap: anywhere;
}

.review__kind {
  overflow: hidden;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-helper-size);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.review__reason {
  color: var(--cms-warning);
}

.review__open {
  flex: none;
  font-size: var(--cms-type-helper-size);
}

@media (max-width: 900px) {
  .texts__layout {
    grid-template-columns: minmax(0, 1fr);
  }

  .texts-nav {
    position: static;
  }

  .texts {
    --texts-columns: minmax(0, 1fr) !important;
  }
}
</style>
