<script setup lang="ts">
import { cmsContent } from '#cms/content'
import { cmsTexts } from '#cms/texts'
import { contentLabel } from '../../admin/content-label'
import { editorUrl } from '../../admin/edit-path'
import { adminErrorKey } from '../../admin/error-key'
import { canSeeLanguages, displayName } from '../../admin/languages'
import { buildTextRows, formatCount, hasText, humanize, rowSources, textName, type TextRow, type TextRowsSources } from '../../admin/texts-rows'
import {
  duplicateOriginals,
  itemStatus,
  navCounter,
  readCollapsedGroups,
  rowNeedsLabel,
  itemTargetKey,
  saveSummary,
  withSectionStarts,
  writeCollapsedGroups,
  type TextsItemBlock,
  type TextsNavGroup,
} from '../../admin/texts-status'
import { useAdminDiscovery } from '../../admin/useAdminDiscovery'
import { useAdminI18n } from '../../admin/useAdminI18n'
import { useAdminLanguages } from '../../admin/useAdminLanguages'
import { useAdminTextsScreen } from '../../admin/useAdminTextsScreen'
import { createSaveSelection } from '../../admin/save-selection'
import { useAdminToast } from '../../admin/useAdminToast'
import type { CmsDiscoveryState } from '../../data/repositories/field-discovery.repository'
import type { CmsItemDraft, CmsItemPreview, CmsItemVersion } from '../../data/repositories/items.repository'
import { mergeVersions, restorePlan } from '../../admin/history'
import type { CmsTextsTarget } from '../../data/repositories/texts-documents.repository'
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
// and goes on the site with "Save to site" (the item) or "Save changes to
// site" (every item with changes, 020-3). Which texts a document has is the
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
  focusAddress.value = focus ?? null
  void router.replace({ query: { ...route.query, doc: docOf(next) } })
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
  if (!current || !address || !shown || !wanted || itemTargetKey(shown.target) !== itemTargetKey(wanted) || shown.locale !== locale.value) {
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

/** The open item in the list of changes (any language), once that list is the latest answer. */
const openItem = computed(() => {
  const shown = screen.loaded.value
  return shown && screen.draftsStatus.value === 'ready' ? screen.draftOf(shown.target) : null
})

/** The document on screen is the one asked for, in the language asked for. */
const documentCurrent = computed(() => {
  const shown = screen.loaded.value
  const wanted = screen.documentTarget.value
  return Boolean(shown && wanted && itemTargetKey(shown.target) === itemTargetKey(wanted) && shown.locale === locale.value)
})

/** The one status next to the title (020-3): the save of its texts first, then the item in every language. */
const status = computed(() => itemStatus({
  save: screen.documentSaveState.value,
  // While another document or language loads, the one still on screen says nothing about it.
  document: documentCurrent.value ? screen.document.value : null,
  item: documentCurrent.value ? openItem.value : null,
  known: screen.draftsStatus.value === 'ready',
}))

const STATUS_ICONS: Record<NonNullable<typeof status.value>, string> = {
  live: 'lucide:circle-check',
  changes: 'lucide:circle-dot',
  offSite: 'lucide:circle-dashed',
  saving: 'lucide:loader',
  error: 'lucide:circle-alert',
  conflict: 'lucide:circle-alert',
}

/** A language as a confirmation names it: a hidden one says so. */
function languageLabel(code: string) {
  const name = languageName(code)
  return languages.value.find(language => language.code === code)?.active === false ? t('cms.texts.hiddenLanguage', { name }) : name
}

/** The tooltip of the status: the languages with changes (not listed next to the title). */
const statusHint = computed(() => {
  const value = status.value

  if (value === 'changes') {
    const codes = openItem.value?.locales ?? (screen.document.value?.draftUpdatedAt ? [locale.value] : [])
    // An editor's changes wait for an owner or admin (020-4).
    return t(canPublish.value ? 'cms.texts.itemStatusHint.changes' : 'cms.texts.itemStatusHint.changesAwaiting', { languages: codes.map(languageLabel).join(', ') })
  }

  return value === 'live' || value === 'offSite' ? t(`cms.texts.itemStatusHint.${value}`) : null
})

/**
 * An entry not on the site (never published in its original, or taken off):
 * Texts can never save it to the site, so it offers no "Save to site" — the
 * status says why and Edit Mode is where it is published (020-3).
 */
const itemOffSite = computed(() => screen.document.value?.kind === 'entry'
  && (Boolean(screen.document.value.archived) || openItem.value?.live === false))

/** The open item has unpublished changes in some language. */
const itemHasChanges = computed(() => documentCurrent.value && Boolean(openItem.value || screen.document.value?.draftUpdatedAt))

/**
 * The drafts of the item can be dropped here: the published texts show again.
 * Before the question the item's preview says whether the server would refuse
 * it (changes other than texts, an entry never published); it checks every
 * Discard anyway.
 */
const canDiscard = computed(() => canPublish.value && !readOnlyReason.value && itemHasChanges.value
  // An entry never on the site has nothing to go back to: it is deleted, not discarded.
  && !(screen.document.value?.kind === 'entry' && !screen.document.value.archived && openItem.value?.live === false))

/** Site texts keep their history here (pages and entries in their editor). */
const canRestore = computed(() => screen.document.value?.kind === 'texts' && canPublish.value && !readOnlyReason.value)

// ── Discard / Restore ────────────────────────────────────────────────

const discardOpen = ref(false)
const discarding = ref(false)
const preparingDiscard = ref(false)
/**
 * The item as the server has it when the question opened (020-1): Discard
 * drops the drafts of every language, so the question names them, how much
 * each changes and whether other people's work is among them, and the
 * discard is confirmed with this marker.
 */
const discardPreview = shallowRef<CmsItemPreview | null>(null)
const discardLanguages = computed(() => (discardPreview.value?.locales ?? [])
  .filter(language => language.draftUpdatedAt)
  .map(language => ({ name: languageName(language.locale), changes: language.changes ?? 0, mine: language.draftMine })))
const discardOthers = computed(() => discardLanguages.value.some(language => !language.mine))

/**
 * Opens the question once the texts are saved. Discard here is for drafts
 * that change texts only: changes of images or structure in any language are
 * discarded in the editor, and an entry never published has no Discard (it is
 * deleted). The server checks the same again.
 */
async function openDiscard() {
  preparingDiscard.value = true

  try {
    const preview = await screen.previewOpenItem()

    if (!preview?.marker) {
      toasts.toast(t('cms.texts.reasons.not_found'), { tone: 'error' })
    } else if (preview.locales.some(language => language.otherChanges)) {
      toasts.toast(t('cms.texts.discardRefused.other_changes'), { tone: 'error' })
    } else if (preview.kind === 'entry' && !preview.originalPublished) {
      toasts.toast(t('cms.texts.discardRefused.entry_initial_draft'), { tone: 'error' })
    } else if (!preview.locales.some(language => language.draftUpdatedAt)) {
      toasts.toast(t('cms.texts.reasons.no_draft'))
    } else {
      discardPreview.value = preview
      discardOpen.value = true
    }
  } catch (cause) {
    toasts.toast(screen.isUnsavedTexts(cause) ? t('cms.texts.unsavedFirst') : t(adminErrorKey(cause)), { tone: 'error' })
  } finally {
    preparingDiscard.value = false
  }
}

/** Discards the drafts of every language of the open document (texts only, C-119, 020-1). */
async function discard() {
  const marker = discardPreview.value?.marker

  if (!marker) {
    return
  }

  discarding.value = true

  try {
    const result = await screen.discardOpen(marker)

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
/** The history of the group (020-7): versions of every language, newest first. */
const groupVersions = shallowRef<CmsItemVersion[]>([])
const groupTotal = ref(0)
const loadingMoreVersions = ref(false)
const chosenRevision = ref<string | null>(null)
/**
 * The group as the server has it when the dialog opened (020-1): a version
 * restores every language it holds, so the question says which, whose drafts
 * it replaces (after a confirmation), which stay and which were deleted; Restore
 * carries this marker.
 */
const restorePreview = shallowRef<CmsItemPreview | null>(null)
const restoreConfirmed = ref(false)
/** What the site shows now: a version, or (old history only) the newest revision of each language. */
const currentVersions = computed(() => groupVersions.value.filter(version => version.current))
const chosenVersion = computed(() => groupVersions.value.find(version => version.revision === chosenRevision.value) ?? null)
const groupRestorePlan = computed(() => (chosenVersion.value && restorePreview.value ? restorePlan(chosenVersion.value, restorePreview.value) : null))
const restoreReplaces = computed(() => (groupRestorePlan.value?.replaced.length ?? 0) > 0)

function versionLanguages(codes: readonly string[]) {
  return codes.map(languageLabel).join(', ')
}

/** A row of the history as a choice: when · languages · who · from where. */
function versionLabel(version: CmsItemVersion) {
  const parts = [revisionDate(version.createdAt), version.legacy ? t('cms.editor.history.legacy', { language: versionLanguages(version.locales) }) : versionLanguages(version.locales)]

  if (version.author) {
    parts.push(version.author)
  }

  if (version.source === 'csv' || version.source === 'texts') {
    parts.push(t(`cms.editor.history.source.${version.source}`))
  }

  return parts.join(' · ')
}

async function openRestore() {
  chosenRevision.value = null
  restoreConfirmed.value = false
  groupVersions.value = []
  groupTotal.value = 0
  restorePreview.value = null
  restoreOpen.value = true

  try {
    const [page, preview] = await Promise.all([screen.groupVersions(), screen.previewOpenItem()])
    groupVersions.value = page.versions
    groupTotal.value = page.total
    restorePreview.value = preview
  } catch (cause) {
    toasts.toast(screen.isUnsavedTexts(cause) ? t('cms.texts.unsavedFirst') : t(adminErrorKey(cause)), { tone: 'error' })
  }
}

async function moreVersions() {
  const last = groupVersions.value.at(-1)

  if (!last || loadingMoreVersions.value) {
    return
  }

  loadingMoreVersions.value = true

  try {
    const page = await screen.groupVersions(last)
    groupVersions.value = mergeVersions(groupVersions.value, page.versions)
    groupTotal.value = page.total
  } catch (cause) {
    toasts.toast(t(adminErrorKey(cause)), { tone: 'error' })
  } finally {
    loadingMoreVersions.value = false
  }
}

watch(chosenRevision, () => {
  restoreConfirmed.value = false
})

function revisionDate(value: string) {
  return new Date(value).toLocaleString(adminLocale.value, { dateStyle: 'medium', timeStyle: 'short' })
}

async function restore() {
  const marker = restorePreview.value?.marker

  if (!chosenRevision.value || !marker || !groupRestorePlan.value?.restored.length || (restoreReplaces.value && !restoreConfirmed.value)) {
    return
  }

  restoring.value = true

  try {
    await screen.restoreGroup(chosenRevision.value, restoreReplaces.value, marker)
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

// ── Save to site (020-3) ─────────────────────────────────────────────
//
// An item goes on the site whole, in every language (020-1). One action,
// confirmed: "Save changes to site" lists every item with changes, whatever
// the language shown, the search or the open group; the person picks which go
// (all ready ones by default). A confirmation publishes only with the markers
// of the previews it showed (C-7, `review-previews.ts`): while they load or
// after they failed nothing can be confirmed; a refusal as changed reads them
// again and waits for a new confirmation.

/** The query of a selection (?doc=…). */
function docOf(value: Selection): string {
  return value.view === 'page' || value.view === 'texts'
    ? `${value.view}:${value.key}`
    : value.view === 'type' ? `type:${value.type}` : `entry:${value.type}:${value.id}`
}

/** Opens a text of an item in a language, focused: where a gap is translated. */
function goToText(target: CmsTextsTarget, language: string, address: string | null) {
  const next = selectionOf(target)
  revealGroup(next)
  focusAddress.value = null
  // The address waits for the new route: before it, the document and language
  // still on screen would match and take the focus.
  void router.replace({ query: { ...route.query, doc: docOf(next), locale: language === defaultLocale.value ? undefined : language } })
    .then(() => {
      focusAddress.value = address
    })
}

function blurActive() {
  if (document.activeElement instanceof HTMLElement) {
    document.activeElement.blur()
  }
}

/** The editor of an item this screen cannot save; site texts have none. */
function itemEditorLink(target: CmsTextsTarget, entryType: string | null) {
  if ('page' in target) {
    return documentEditorLink({ view: 'page', key: target.page })
  }

  const type = 'entry' in target ? (target.type || entryType) : null
  return 'entry' in target && type ? documentEditorLink({ view: 'entry', type, id: target.entry }) : null
}

function itemLabel(draft: CmsItemDraft | null, target: CmsTextsTarget) {
  if ('texts' in target) {
    return humanize(draft?.label ?? target.texts)
  }

  if ('page' in target) {
    return pageItems.value.find(page => page.key === target.page)?.label ?? draft?.label ?? target.page
  }

  return draft?.label || t('cms.texts.untitled')
}

function itemKind(target: CmsTextsTarget) {
  return 'entry' in target
    ? typeItems.value.find(type => type.key === target.type)?.label ?? target.type
    : 'page' in target ? t('cms.texts.kindPage') : t('cms.texts.siteTexts')
}

/** Why an item stays in drafts. */
function blockText(block: TextsItemBlock, preview: CmsItemPreview) {
  return block === 'open_in_editor' && preview.openBy
    ? t('cms.texts.save.short.openBy', { name: preview.openBy })
    : t(`cms.texts.save.short.${block}`)
}

/** The languages of a preview whose drafts go on the site. */
function draftedLocales(preview: CmsItemPreview | null | undefined) {
  return (preview?.locales ?? []).filter(language => language.draftUpdatedAt)
}

// ── Every item with changes ──

const saveAllOpen = ref(false)
const preparingAll = ref(false)
const savingAll = ref(false)
let allSession = 0

/** The count is shown only when the list is the latest answer (not while it loads or after a failure). */
const draftsKnown = computed(() => screen.draftsStatus.value === 'ready')

const saveAllButton = computed(() => draftsKnown.value && screen.drafts.value.length > 0
  ? t('cms.texts.save.all', { count: formatCount(screen.drafts.value.length) })
  : t('cms.texts.save.allNone'))

/** Off only when it is known there is nothing: no drafts and no text still saving into one. */
const saveAllDisabled = computed(() => draftsKnown.value && screen.drafts.value.length === 0 && screen.saveState.value === 'saved')

const order = computed(() => languages.value.map(language => language.code))
/** Every item the review read: the ready ones are listed with a checkbox, the others stay in drafts. */
const summary = computed(() => saveSummary([...screen.review.previews.value.values()], order.value))
/** The ready items the person chose (the first reading of the question chooses them all). */
const saveChoice = createSaveSelection()
const chosen = computed(() => summary.value.ready.filter(preview => saveChoice.has(itemTargetKey(preview.target))))
const chosenTargets = computed(() => chosen.value.map(preview => preview.target))
/** The counters and warnings of the dialog count only the chosen items. */
const chosenSummary = computed(() => saveSummary(chosen.value, order.value))
const everythingBox = computed(() => ({
  checked: chosen.value.length > 0 && chosen.value.length === summary.value.ready.length,
  indeterminate: chosen.value.length > 0 && chosen.value.length < summary.value.ready.length,
}))
/** Can be confirmed: every preview loaded, something is chosen, each chosen with the marker shown. */
const allReady = computed(() => screen.review.status.value === 'ready' && chosenTargets.value.length > 0
  && screen.review.confirmed(chosenTargets.value) !== null)

function setChosen(target: CmsTextsTarget, on: boolean) {
  saveChoice.set([itemTargetKey(target)], on)
}

function setEverything(on: boolean) {
  saveChoice.set(summary.value.ready.map(preview => itemTargetKey(preview.target)), on)
}

// Only the first reading of a question chooses every ready item; a reading
// again (after `changed` or a failure) keeps what the person chose (C-1).
watch(() => screen.review.status.value, (status) => {
  if (status === 'ready') {
    saveChoice.seed(summary.value.ready.map(preview => itemTargetKey(preview.target)))
  }
})
/** The review is read and no item can go: only Close (a person who unchecked everything keeps the disabled button). */
const nothingReady = computed(() => screen.review.status.value === 'ready' && summary.value.ready.length === 0)
/** The list of items and its previews are read again: shown as a check, never as a failure. */
const retryingAll = ref(false)
const allChecking = computed(() => retryingAll.value || screen.review.status.value === 'loading')
const allStale = computed(() => !savingAll.value && !retryingAll.value && (screen.review.status.value === 'error' || screen.review.status.value === 'idle'))

/**
 * Opens the question once every text is saved: the active field is blurred,
 * the autosave settles, the list of items reloads. A text that failed or is
 * in conflict stops here, so nothing goes out without it.
 */
async function openSaveAll() {
  preparingAll.value = true

  try {
    blurActive()
    const unsaved = await screen.settle()

    if (unsaved.length > 0) {
      toasts.toast(t('cms.texts.unsaved'), { tone: 'error' })
      return
    }

    if (screen.drafts.value.length === 0) {
      toasts.toast(t('cms.texts.nothingToPublish'))
      return
    }

    allSession++
    saveChoice.start()
    saveAllOpen.value = true
    void screen.previewAll()
  } catch (cause) {
    toasts.toast(t(adminErrorKey(cause)), { tone: 'error' })
  } finally {
    preparingAll.value = false
  }
}

/** The list of items first (one may be gone or changed), then its previews. */
async function retryAll() {
  retryingAll.value = true

  try {
    await screen.loadDrafts().catch(() => undefined)
    await screen.previewAll()
  } finally {
    retryingAll.value = false
  }
}

// Closing the question spends its previews: the next one reads them again.
watch(saveAllOpen, (open) => {
  if (!open) {
    screen.review.reset()
  }
})

async function saveAll() {
  const targets = chosenTargets.value

  if (targets.length === 0 || !allReady.value) {
    return
  }

  const session = allSession
  savingAll.value = true

  try {
    const { results, interrupted } = await screen.publishAll(targets)
    const went = results.filter(result => result.status === 'published')
    const here = session === allSession && saveAllOpen.value

    // What went is not chosen again when the question is read again.
    saveChoice.forget(went.map(result => itemTargetKey(result.target)))

    if (screen.refreshFailed.value) {
      toasts.toast(t('cms.texts.refreshFailed'), { tone: 'error' })
    }

    // Cut short (C-4): what went, what did not, what is not known. Never "failed"
    // when some of it is on the site. The rest is not sent again without the
    // person: the question is read again for a new confirmation.
    if (interrupted) {
      const unknown = interrupted.unknown ? interrupted.failed.length : 0
      const notSaved = results.length - went.length + (interrupted.unknown ? 0 : interrupted.failed.length) + interrupted.unsent.length

      toasts.toast(went.length === 0 && unknown === 0
        ? t(adminErrorKey(interrupted.error))
        : [
            t('cms.texts.save.saved', { count: formatCount(went.length) }),
            notSaved > 0 ? t('cms.texts.save.notSaved', { count: formatCount(notSaved) }) : '',
            unknown > 0 ? t('cms.texts.save.unknown', { count: formatCount(unknown) }) : '',
          ].filter(Boolean).join(' '),
      { tone: 'error' })

      if (here) {
        void retryAll()
      }

      return
    }

    // Something changed since the person looked: what changed did not go. The
    // question stays open with new previews, to be confirmed again.
    const changed = results.filter(result => result.reason === 'changed' || result.reason === 'version_conflict').length

    if (changed > 0) {
      // One message: how many went, how many need a new confirmation.
      toasts.toast(went.length > 0
        ? t('cms.texts.save.savedChanged', { count: formatCount(went.length), changed: formatCount(changed) })
        : t('cms.texts.reviewChanged'),
      { tone: went.length > 0 ? 'neutral' : 'error' })

      if (here) {
        void retryAll()
      }

      return
    }

    const skipped = results
      .filter(result => result.status === 'skipped')
      .map(result => itemLabel(screen.draftOf(result.target), result.target))

    if (here) {
      saveAllOpen.value = false
    }

    toasts.toast(skipped.length > 0
      ? t('cms.texts.save.savedSkipped', { count: formatCount(went.length), skipped: skipped.join(', ') })
      : t('cms.texts.save.saved', { count: formatCount(went.length) }),
    { tone: skipped.length > 0 ? 'neutral' : 'success' })
  } catch (cause) {
    toasts.toast(t(adminErrorKey(cause)), { tone: 'error' })

    // Still the same question: its previews are spent, read them again for a new confirmation.
    if (session === allSession && saveAllOpen.value) {
      void retryAll()
    }
  } finally {
    savingAll.value = false
  }
}

/** A blocked item with gaps: the question closes and its first gap opens. */
function translateItem(preview: CmsItemPreview) {
  const gap = preview.gaps.find(item => item.count > 0)
  saveAllOpen.value = false
  goToText(preview.target, gap?.locale ?? locale.value, gap?.addresses[0] ?? null)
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
 * says what it did (an import with anything to look at keeps its report).
 */
function onImported(result: { locale: string, count: number, published: number }) {
  if (result.locale !== locale.value) {
    locale.value = result.locale
  }

  const name = languageName(result.locale)

  if (result.count === 0) {
    toasts.toast(t('cms.texts.file.importedNone', { name }))
    return
  }

  // Imported and saved to the site (020-6): said with how many documents went.
  if (result.published > 0) {
    toasts.toast(t('cms.texts.file.importedPublished', { count: formatCount(result.count), name, published: formatCount(result.published) }), { tone: 'success' })
    return
  }

  toasts.toast(t('cms.texts.file.imported', { count: formatCount(result.count), name }), { tone: 'success' })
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
          <AdminButton
            v-if="canSeeLanguages(can)"
            to="/admin/languages"
            variant="ghost"
            size="sm"
          >
            <Icon
              name="lucide:globe"
              aria-hidden="true"
            />
            {{ t('cms.texts.languagesLink') }}
          </AdminButton>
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
              :disabled="saveAllDisabled"
              :loading="preparingAll"
              @click="openSaveAll"
            >
              {{ saveAllButton }}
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
                  :tabindex="statusHint ? 0 : undefined"
                >
                  <template v-if="status">
                    <Icon
                      :name="STATUS_ICONS[status]"
                      aria-hidden="true"
                    />
                    {{ t(`cms.texts.itemStatus.${status}`) }}
                    <span
                      v-if="statusHint"
                      class="texts-doc__tip"
                    >{{ statusHint }}</span>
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
                  :loading="preparingDiscard"
                  @click="openDiscard"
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
              {{ t(!canPublish ? 'cms.texts.autosaveHintEditor' : itemOffSite ? 'cms.texts.autosaveHintOffSite' : 'cms.texts.autosaveHint') }}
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
      :title="t('cms.texts.discardTitle', { name: documentTitle })"
    >
      <p class="texts-dialog__text">
        {{ t('cms.texts.discardText') }}
      </p>
      <ul class="texts-dialog__list">
        <li
          v-for="language in discardLanguages"
          :key="language.name"
        >
          {{ t('cms.texts.discardLanguage', { language: language.name, count: formatCount(language.changes) }) }}
        </li>
      </ul>
      <p
        v-if="discardOthers"
        class="texts-dialog__text texts-dialog__warning"
      >
        {{ t('cms.texts.discardOthers') }}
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
      :title="t('cms.texts.restoreTitle', { name: documentTitle })"
    >
      <p class="texts-dialog__text">
        {{ t('cms.texts.restoreText') }}
      </p>
      <p
        v-if="groupVersions.length === 0"
        class="texts-dialog__text"
      >
        {{ t('cms.texts.noRevisions') }}
      </p>
      <template v-else>
        <p
          v-if="currentVersions.length > 0"
          class="texts-dialog__text"
        >
          {{ t('cms.texts.restoreCurrent', { version: currentVersions.map(versionLabel).join('; ') }) }}
        </p>
        <AdminRadioGroup
          v-model="chosenRevision"
          :label="t('cms.texts.restoreChoose')"
          :options="groupVersions.filter(version => !version.current).map(version => ({ value: version.revision, label: versionLabel(version) }))"
        />
        <button
          v-if="groupVersions.length < groupTotal"
          type="button"
          class="texts__link"
          :disabled="loadingMoreVersions"
          @click="moreVersions"
        >
          {{ t('cms.editor.history.more', { shown: groupVersions.length, total: groupTotal }) }}
        </button>
      </template>
      <ul
        v-if="groupRestorePlan"
        class="texts-dialog__list"
      >
        <li v-if="groupRestorePlan.restored.length > 0">
          {{ t('cms.editor.history.plan.restored', { languages: versionLanguages(groupRestorePlan.restored) }) }}
        </li>
        <li v-else>
          {{ t('cms.editor.history.nothingToRestore', { languages: versionLanguages(groupRestorePlan.skipped) }) }}
        </li>
        <li v-if="groupRestorePlan.untouched.length > 0">
          {{ t('cms.editor.history.plan.untouched', { languages: versionLanguages(groupRestorePlan.untouched) }) }}
        </li>
        <li v-if="groupRestorePlan.restored.length > 0 && groupRestorePlan.skipped.length > 0">
          {{ t('cms.editor.history.plan.skipped', { languages: versionLanguages(groupRestorePlan.skipped) }) }}
        </li>
      </ul>
      <AdminCheckbox
        v-if="restoreReplaces"
        v-model="restoreConfirmed"
        class="texts-dialog__confirm"
        :label="t('cms.texts.restoreReplaces', { languages: versionLanguages(groupRestorePlan?.replaced ?? []) })"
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
          :disabled="!chosenRevision || !restorePreview?.marker || !groupRestorePlan?.restored.length || (restoreReplaces && !restoreConfirmed)"
          :loading="restoring"
          @click="restore"
        >
          {{ t('cms.texts.restoreToDraft') }}
        </AdminButton>
      </template>
    </AdminDialog>

    <AdminDialog
      v-model:open="saveAllOpen"
      :title="t('cms.texts.save.allTitle')"
      :persistent="savingAll"
    >
      <div class="save">
        <p
          v-if="allChecking"
          class="save__line"
          role="status"
        >
          {{ t('cms.texts.reviewLoading') }}
        </p>
        <div
          v-else-if="allStale"
          class="save__problem"
          role="alert"
        >
          <span>{{ t('cms.texts.reviewFailed') }}</span>
          <AdminButton
            variant="secondary"
            size="sm"
            @click="retryAll"
          >
            {{ t('cms.texts.reviewRetry') }}
          </AdminButton>
        </div>
        <template v-else-if="screen.review.status.value === 'ready'">
          <template v-if="summary.ready.length > 0">
            <dl class="save__stats">
              <div class="save__stat">
                <dt>{{ t('cms.texts.save.stats.documents') }}</dt>
                <dd>{{ formatCount(chosen.length) }}</dd>
              </div>
              <div class="save__stat">
                <dt>{{ t('cms.texts.save.stats.changes') }}</dt>
                <dd>{{ formatCount(chosenSummary.changes) }}</dd>
              </div>
              <div class="save__stat save__stat--wide">
                <dt>{{ t('cms.texts.save.stats.languages') }}</dt>
                <dd>{{ chosenSummary.locales.map(languageLabel).join(', ') || '—' }}</dd>
              </div>
            </dl>
            <p
              v-if="chosenSummary.others"
              class="save__line save__line--warning"
            >
              {{ t('cms.texts.save.others') }}
            </p>
            <AdminCheckbox
              :model-value="everythingBox.checked"
              :indeterminate="everythingBox.indeterminate"
              :label="t('cms.texts.file.selectAll')"
              :disabled="savingAll"
              @update:model-value="setEverything($event)"
            />
            <ul class="save__rows save__rows--ready">
              <li
                v-for="preview in summary.ready"
                :key="itemTargetKey(preview.target)"
                class="save__row save__row--go"
              >
                <AdminCheckbox
                  class="save__name"
                  :model-value="saveChoice.has(itemTargetKey(preview.target))"
                  :label="itemLabel(screen.draftOf(preview.target), preview.target)"
                  :disabled="savingAll"
                  @update:model-value="setChosen(preview.target, $event)"
                />
                <span class="save__muted">{{ itemKind(preview.target) }} · {{ draftedLocales(preview).map(language => t('cms.texts.save.languageShort', { language: languageLabel(language.locale), count: formatCount(language.changes ?? 0) })).join(', ') }}</span>
              </li>
            </ul>
          </template>
          <p
            v-else
            class="save__line"
          >
            {{ t('cms.texts.save.nothingReady') }}
          </p>
          <details
            v-if="summary.blocked.length > 0"
            class="save__stay"
            :open="summary.ready.length === 0"
          >
            <summary>
              {{ t('cms.texts.save.stay', { count: formatCount(summary.blocked.length) }) }}
              <Icon
                name="lucide:chevron-down"
                class="cms-disclosure"
                aria-hidden="true"
              />
            </summary>
            <ul class="save__rows">
              <li
                v-for="item in summary.blocked"
                :key="itemTargetKey(item.preview.target)"
                class="save__row"
              >
                <span
                  class="save__name"
                  :title="itemLabel(screen.draftOf(item.preview.target), item.preview.target)"
                >{{ itemLabel(screen.draftOf(item.preview.target), item.preview.target) }}</span>
                <span class="save__muted">{{ itemKind(item.preview.target) }} · {{ blockText(item.block, item.preview) }}</span>
                <button
                  v-if="item.block === 'incomplete'"
                  type="button"
                  class="texts__link save__action"
                  @click="translateItem(item.preview)"
                >
                  {{ t('cms.texts.save.translate') }}
                </button>
                <a
                  v-else-if="(item.block === 'other_changes' || item.block === 'not_live') && itemEditorLink(item.preview.target, screen.draftOf(item.preview.target)?.entryType ?? null)"
                  :href="itemEditorLink(item.preview.target, screen.draftOf(item.preview.target)?.entryType ?? null)!"
                  :aria-label="`${t('cms.texts.openEditor')}: ${itemLabel(screen.draftOf(item.preview.target), item.preview.target)}`"
                  class="texts__link save__action"
                >
                  {{ t('cms.texts.openEditor') }}
                </a>
              </li>
            </ul>
          </details>
        </template>
      </div>
      <template #footer>
        <template v-if="nothingReady">
          <AdminButton
            variant="secondary"
            size="md"
            @click="saveAllOpen = false"
          >
            {{ t('cms.common.close') }}
          </AdminButton>
        </template>
        <template v-else>
          <AdminButton
            variant="secondary"
            size="md"
            :disabled="savingAll"
            @click="saveAllOpen = false"
          >
            {{ t('cms.common.cancel') }}
          </AdminButton>
          <AdminButton
            variant="primary"
            size="md"
            :disabled="!allReady"
            :loading="savingAll || allChecking"
            @click="saveAll"
          >
            {{ screen.review.status.value === 'ready' && !retryingAll ? t('cms.texts.save.allConfirm', { count: formatCount(chosen.length) }) : t('cms.texts.save.allConfirmPending') }}
          </AdminButton>
        </template>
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

/* Narrow: the actions go under the name instead of squeezing it. */
@media (max-width: 640px) {
  .texts-doc__head {
    flex-wrap: wrap;
  }
}

.texts-doc__status {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
}

.texts-doc__status:focus-visible {
  outline: 2px solid var(--cms-ring);
  outline-offset: 2px;
  border-radius: var(--cms-radius-sm);
}

.texts-doc__status--live {
  color: var(--cms-success-text);
}

.texts-doc__status--changes {
  color: var(--cms-warning);
}

/* The languages with changes: read by assistive technology always, shown on hover and keyboard focus. */
.texts-doc__tip {
  position: absolute;
  inset-block-start: calc(100% + 6px);
  inset-inline-start: 0;
  z-index: 3;
  width: max-content;
  max-width: 22rem;
  padding: 3px var(--cms-space-2);
  border-radius: var(--cms-radius-sm);
  background: var(--cms-neutral-900);
  color: var(--cms-neutral-0);
  font-size: var(--cms-type-helper-size);
  font-weight: 400;
  line-height: var(--cms-type-helper-line);
  pointer-events: none;
  clip-path: inset(50%);
  opacity: 0;
}

.texts-doc__status:hover .texts-doc__tip,
.texts-doc__status:focus-visible .texts-doc__tip {
  clip-path: none;
  opacity: 1;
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

/* Discard: the languages whose drafts go, and a warning about other people's work. */
.texts-dialog__list {
  margin: 0 0 var(--cms-space-3);
  padding-left: var(--cms-space-5);
  font-size: var(--cms-type-body-small-size);
}

.texts-dialog__warning {
  color: var(--cms-warning);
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

/* Save to site (020-3): a compact confirmation — lines and one list, no tabs or cards. */
.save {
  display: grid;
  gap: var(--cms-space-2);
  font-size: var(--cms-type-body-small-size);
}

.save__line {
  margin: 0;
  color: var(--cms-text-secondary);
}

.save__line--warning {
  color: var(--cms-warning);
}

/* The previews could not be read (or are spent): saving waits for Retry. */
.save__problem {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--cms-space-3);
  color: var(--cms-destructive-text);
}

.save__muted {
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-helper-size);
}

.save__stats {
  display: flex;
  flex-wrap: wrap;
  gap: var(--cms-space-2) var(--cms-space-6);
  margin: 0 0 var(--cms-space-1);
}

.save__stat {
  display: grid;
  gap: 2px;
}

.save__stat--wide {
  flex: 1 1 12rem;
}

.save__stat dt {
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-helper-size);
}

.save__stat dd {
  margin: 0;
  color: var(--cms-foreground);
  font-size: var(--cms-type-h3-size);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.save__stat--wide dd {
  font-size: var(--cms-type-body-size);
  font-weight: 500;
  line-height: var(--cms-type-h3-line);
}

.save__row--go {
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
}

.save__rows--ready {
  margin-top: 0;
}

.save__stay summary {
  cursor: pointer;
  color: var(--cms-text-secondary);
}

.save__rows {
  max-height: 16rem;
  overflow-y: auto;
  margin: var(--cms-space-2) 0 0;
  padding: 0;
  border-top: var(--cms-border-width) solid var(--cms-border-subtle);
  list-style: none;
}

.save__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: baseline;
  gap: var(--cms-space-3);
  padding: 6px 0;
  border-bottom: var(--cms-border-width) solid var(--cms-border-subtle);
}

.save__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.save__action {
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
