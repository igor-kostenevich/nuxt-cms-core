import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch, type Ref } from 'vue'
import { createFieldDiscoveryRepository, type CmsTypeFieldPattern } from '../data/repositories/field-discovery.repository'
import { CmsDataError } from '../data/errors'
import { leaveConfirmed } from './session-end'
import { createReviewPreviews } from './review-previews'
import {
  createItemsRepository,
  itemRefusalOf,
  type CmsItemDraft,
  type CmsItemPreview,
  type CmsItemPublishInterruption,
  type CmsItemVersion,
  type CmsItemTarget,
} from '../data/repositories/items.repository'
import {
  createTextsDocumentsRepository,
  type CmsTextsActionResult,
  type CmsTextsTarget,
  type CmsTextValue,
} from '../data/repositories/texts-documents.repository'
import {
  createTextsScreenRepository,
  type CmsTextsDocument,
  type CmsTextsEntriesQuery,
  type CmsTextsEntryRow,
  type CmsTextsSearchHit,
  type CmsTextUnit,
} from '../data/repositories/texts-screen.repository'
import { createTextsRepository, type RegisteredPage } from '../data/repositories/texts.repository'
import { cmsSchemaHash, ensureCmsSchema, type AdminSchemaStatus } from './schema-sync'
import { createTextsAutosave } from './texts-autosave'
import { hasText, originalOf } from './texts-rows'
import { exceedsLimit, itemTargetKey } from './texts-status'

/**
 * Data of the Texts screen (010c-3): counters, one open document, the entries
 * of a type a page at a time, the search, autosave and Publish. Nothing loads
 * the whole site: a document is read when it is opened, entries 50 at a time,
 * counters of a type when the type is reached (lazily, after pages and site
 * texts). Browser only.
 */

export interface TextsCounter {
  total: number
  translated: number
}

export interface TextContext {
  target: CmsTextsTarget
  locale: string
  address: string
  /** Pages are judged by their registry; others need the schema. */
  schemaHash: string | null
}

/** The key of a text in autosave: language, document, address. */
export function textKey(locale: string, target: CmsTextsTarget, address: string): string {
  return `${locale}|${itemTargetKey(target)}|${address}`
}

const ENTRIES_PAGE = 50
const SEARCH_PAGE = 50
const SEARCH_DEBOUNCE_MS = 300
const COUNTERS_DEBOUNCE_MS = 2000

interface EntriesState {
  rows: CmsTextsEntryRow[]
  total: number
  loading: boolean
  error: unknown
  search: string
  archived: boolean
}

export function useAdminTextsScreen(options: {
  locale: Ref<string>
  defaultLocale: Ref<string>
  types: Ref<string[]>
}) {
  const { locale, defaultLocale } = options
  const screen = createTextsScreenRepository()
  const documents = createTextsDocumentsRepository()
  const items = createItemsRepository()
  const registry = createTextsRepository()
  const discovery = createFieldDiscoveryRepository()

  const translating = computed(() => locale.value !== defaultLocale.value)
  const schema = ref<AdminSchemaStatus | 'checking'>('checking')
  /** The hash sent with reads and writes that depend on the schema; null until it is known to be this build's. */
  const schemaHash = computed(() => (schema.value === 'ready' ? cmsSchemaHash : null))
  /**
   * Site texts and entries are judged by the schema of this build, which must
   * be current in the database (S-7). Without it (no secret key to sync it,
   * or a newer deployment holds it) they are not read at all: the screen says
   * why instead of asking and failing; pages work as before.
   */
  const schemaBlocked = computed(() => schema.value === 'unavailable' || schema.value === 'stale')
  let schemaKnown: () => void = () => undefined
  /** Resolves once the schema status is known: a document that needs it waits for this. */
  const schemaChecked = new Promise<void>((resolve) => {
    schemaKnown = resolve
  })

  // ── Counters ─────────────────────────────────────────────────────────
  const counters = reactive<Record<string, TextsCounter>>({})
  /** Types whose counters are being computed: shown as loading, never as 0/0. */
  const countingTypes = reactive(new Set<string>())
  let countersTimer: ReturnType<typeof setTimeout> | null = null
  let countersRun = 0

  function setCounter(kind: string, key: string, value: TextsCounter) {
    counters[`${kind}:${key}`] = value
  }

  /**
   * The counters of one type, a slice of its entries at a time (a cold read of
   * thousands in one request would not last); `isCurrent` stops it when the
   * counters were asked again meanwhile. Left unknown on failure, never 0/0.
   */
  async function countType(type: string, isCurrent: () => boolean) {
    countingTypes.add(type)

    try {
      const sum = { total: 0, translated: 0 }
      let after: string | null = null

      do {
        const slice = await screen.progressSlice(locale.value, schemaHash.value, type, after)

        if (!isCurrent()) {
          return
        }

        sum.total += slice.total
        sum.translated += slice.translated
        after = slice.next
      } while (after)

      setCounter('type', type, sum)
    } catch {
      // Left unknown, not 0/0.
    } finally {
      // A stale run leaves the mark to the run that replaced it.
      if (isCurrent()) {
        countingTypes.delete(type)
      }
    }
  }

  async function countTypes(types: string[], run: number) {
    // One type at a time: the open type first, the rest in the background.
    for (const type of types) {
      if (run !== countersRun) {
        return
      }

      await countType(type, () => run === countersRun)
    }
  }

  /** Pages and site texts at once; types after them, `first` first. */
  async function loadCounters(first: string | null = null) {
    const run = ++countersRun

    for (const key of Object.keys(counters)) {
      Reflect.deleteProperty(counters, key)
    }

    const rows = await screen.progress(locale.value, schemaHash.value, [])

    if (run !== countersRun) {
      return
    }

    for (const row of rows) {
      setCounter(row.kind, row.key, row)
    }

    if (schemaHash.value) {
      const types = options.types.value
      void countTypes(first && types.includes(first) ? [first, ...types.filter(type => type !== first)] : types, run)
    }
  }

  /** After saves: the counters of what changed, a moment later (B9). */
  function refreshCountersSoon(target: CmsTextsTarget) {
    if (countersTimer) {
      clearTimeout(countersTimer)
    }

    countersTimer = setTimeout(() => {
      countersTimer = null
      const run = countersRun

      if ('entry' in target) {
        void countType(target.type, () => run === countersRun)
        return
      }

      void screen.progress(locale.value, schemaHash.value, [])
        .then((rows) => {
          if (run === countersRun) {
            for (const row of rows) {
              setCounter(row.kind, row.key, row)
            }
          }
        })
        .catch(() => undefined)
    }, COUNTERS_DEBOUNCE_MS)
  }

  // ── Metadata ─────────────────────────────────────────────────────────
  const pages = shallowRef<RegisteredPage[]>([])
  const patterns = reactive(new Map<string, CmsTypeFieldPattern[]>())

  async function loadRegistry() {
    pages.value = await registry.listPages()
  }

  /** The patterns of a type (labels, order). A failed read is not remembered: the next open asks again. */
  async function loadPatterns(type: string, fresh = false) {
    if (fresh || !patterns.has(type)) {
      try {
        patterns.set(type, await discovery.typeFields(type))
      } catch {
        return patterns.get(type) ?? []
      }
    }

    return patterns.get(type)!
  }

  // ── The open document ────────────────────────────────────────────────
  const document = shallowRef<CmsTextsDocument | null>(null)
  /** What the screen asks for (the URL); `loaded` is what `document` actually is. */
  const documentTarget = shallowRef<CmsTextsTarget | null>(null)
  /**
   * The target and language `document` was read for. Every write, key and
   * state of a text comes from this, never from the current navigation: while
   * the next document loads, the old one is still on screen, and a text typed
   * there belongs to it (C-4).
   */
  const loaded = shallowRef<{ target: CmsTextsTarget, locale: string } | null>(null)
  const documentLoading = ref(false)
  const documentError = shallowRef<unknown>(null)
  let documentRun = 0
  /** Counts the writes that landed: a read that began before one is stale (C-17). */
  let writesLanded = 0

  async function openDocument(target: CmsTextsTarget | null) {
    const run = ++documentRun
    documentTarget.value = target
    documentError.value = null

    if (!target) {
      document.value = null
      loaded.value = null
      documentLoading.value = false
      return
    }

    documentLoading.value = true
    const requestLocale = locale.value

    try {
      if (!('page' in target)) {
        await schemaChecked

        if (run !== documentRun) {
          return
        }

        if (schemaBlocked.value) {
          document.value = null
          loaded.value = null
          return
        }
      }

      // A write that lands while the document is read may be missing from it: read again (a few times).
      for (let attempt = 0; attempt < 3; attempt++) {
        const landed = writesLanded
        const read = await screen.document(target, requestLocale, 'page' in target ? schemaHash.value : (schemaHash.value ?? cmsSchemaHash))

        if ('entry' in target) {
          await loadPatterns(target.type)
        }

        if (run !== documentRun) {
          return
        }

        if (landed !== writesLanded && attempt < 2) {
          continue
        }

        document.value = read
        loaded.value = { target, locale: requestLocale }
        // Saved texts show the server's values again; pending ones stay.
        autosave.forgetSaved(`${requestLocale}|${itemTargetKey(target)}|`)
        return
      }
    } catch (cause) {
      if (run === documentRun) {
        document.value = null
        loaded.value = null
        documentError.value = cause
      }
    } finally {
      if (run === documentRun) {
        documentLoading.value = false
      }
    }
  }

  function reloadDocument() {
    return openDocument(documentTarget.value)
  }

  /** The stored value a text of the language starts from (the first `expected`). */
  function storedOf(unit: CmsTextUnit): CmsTextValue {
    // By the language the document was read for, not the one the screen is switching to.
    return loaded.value && loaded.value.locale !== defaultLocale.value ? unit.translation : unit.original
  }

  // ── Autosave ─────────────────────────────────────────────────────────
  /** The draft time each write left, by language and document (null: no draft left). */
  const draftTimes = new Map<string, string | null>()

  const autosave = createTextsAutosave<TextContext>({
    async write(context, value, expected) {
      const result = await documents.set(context.target, context.locale, { [context.address]: value }, {
        expected: { [context.address]: expected },
        schemaHash: context.schemaHash,
      })

      if (result.conflicts.length > 0) {
        return { conflict: true }
      }

      draftTimes.set(`${context.locale}|${itemTargetKey(context.target)}`, result.updatedAt)
      return { ok: true }
    },
    async read(context) {
      const fresh = await screen.document(context.target, context.locale, context.schemaHash ?? cmsSchemaHash)
      const unit = fresh.units.find(item => item.address === context.address)
      const original = context.locale === defaultLocale.value
      return (original ? unit?.original : unit?.translation) ?? null
    },
    onSaved(context, value) {
      writesLanded++
      // The open document shows what is stored now; its counters follow.
      const current = document.value
      const shown = loaded.value

      if (current && shown && itemTargetKey(shown.target) === itemTargetKey(context.target) && context.locale === shown.locale) {
        const units = current.units.map((unit) => {
          if (unit.address !== context.address) {
            return unit
          }

          const next = context.locale === defaultLocale.value ? { ...unit, original: value } : { ...unit, translation: value }
          const counted = hasText(originalOf(next))
          return { ...next, counted, translated: context.locale !== defaultLocale.value && counted && hasText(next.translation) }
        })

        // The draft this write left: Discard and Restore follow it.
        const draftUpdatedAt = draftTimes.get(`${context.locale}|${itemTargetKey(context.target)}`)
        document.value = { ...current, units, draftUpdatedAt: draftUpdatedAt === undefined ? current.draftUpdatedAt : draftUpdatedAt }
      }

      refreshCountersSoon(context.target)
      refreshDraftsSoon()
    },
  })

  /** A text of the document on screen: its target and language are the ones it was read for. */
  function contextOf(unit: CmsTextUnit): TextContext | null {
    const shown = loaded.value

    if (!shown) {
      return null
    }

    return { target: shown.target, locale: shown.locale, address: unit.address, schemaHash: 'page' in shown.target ? null : cmsSchemaHash }
  }

  function keyOf(unit: CmsTextUnit): string | null {
    const shown = loaded.value
    return shown ? textKey(shown.locale, shown.target, unit.address) : null
  }

  /** What a field shows: what was typed (saved or not), else the stored value. */
  function valueOf(unit: CmsTextUnit): CmsTextValue {
    const key = keyOf(unit)
    return key ? autosave.valueOf(key, storedOf(unit)) : storedOf(unit)
  }

  function change(unit: CmsTextUnit, value: CmsTextValue) {
    const key = keyOf(unit)
    const context = contextOf(unit)

    if (key && context) {
      autosave.change(key, context, storedOf(unit), value)
    }
  }

  function flush(unit: CmsTextUnit) {
    const key = keyOf(unit)
    return key ? autosave.flush(key) : Promise.resolve()
  }

  function stateOf(unit: CmsTextUnit) {
    const key = keyOf(unit)
    return key ? autosave.state(key) : undefined
  }

  /** The whole screen: the worst state of any text. */
  const saveState = computed<'saved' | 'saving' | 'error' | 'conflict'>(() => {
    let state: 'saved' | 'saving' | 'error' | 'conflict' = 'saved'

    for (const current of autosave.states.values()) {
      if (current.status === 'conflict') {
        return 'conflict'
      }

      if (current.status === 'error') {
        state = 'error'
      } else if (state === 'saved' && (current.status === 'pending' || current.status === 'saving')) {
        state = 'saving'
      }
    }

    return state
  })

  /**
   * The state of the texts of the open document (its language): the status
   * next to its title. Texts of another document keep their own state (their
   * rows, Publish and leaving the screen still stop on them).
   */
  const documentSaveState = computed<'saved' | 'saving' | 'error' | 'conflict'>(() => {
    const shown = loaded.value

    if (!shown) {
      return 'saved'
    }

    const prefix = `${shown.locale}|${itemTargetKey(shown.target)}|`
    let state: 'saved' | 'saving' | 'error' | 'conflict' = 'saved'

    for (const [key, current] of autosave.states) {
      if (!key.startsWith(prefix)) {
        continue
      }

      if (current.status === 'conflict') {
        return 'conflict'
      }

      if (current.status === 'error') {
        state = 'error'
      } else if (state === 'saved' && (current.status === 'pending' || current.status === 'saving')) {
        state = 'saving'
      }
    }

    return state
  })

  /**
   * Texts of the open document that failed because they are too long: the
   * server refuses them again until they are shortened, so they get no Retry
   * (their field says what to do). Others failed for a passing reason.
   */
  const tooLongKeys = computed(() => {
    const keys = new Set<string>()

    for (const unit of document.value?.units ?? []) {
      const key = keyOf(unit)
      const current = key ? autosave.states.get(key) : undefined

      if (key && current?.status === 'error' && exceedsLimit(unit, current.local)) {
        keys.add(key)
      }
    }

    return keys
  })

  /** A text of the open document failed for a reason a Retry may fix (the network, the server). */
  const documentRetryable = computed(() => {
    const shown = loaded.value

    if (!shown) {
      return false
    }

    const prefix = `${shown.locale}|${itemTargetKey(shown.target)}|`
    return [...autosave.states].some(([key, current]) => key.startsWith(prefix) && current.status === 'error' && !tooLongKeys.value.has(key))
  })

  /** Retries every text that failed, except a text too long to be saved (sending it again changes nothing). */
  async function retryFailed() {
    await Promise.all([...autosave.states]
      .filter(([key, current]) => current.status === 'error' && !tooLongKeys.value.has(key))
      .map(([key]) => autosave.flush(key)))
  }

  function warnBeforeLeave(event: BeforeUnloadEvent) {
    // «Leave without saving» was already confirmed in the CMS's dialog (023).
    if (autosave.dirty() && !leaveConfirmed()) {
      event.preventDefault()
    }
  }

  // Not at setup: the page is also rendered on the server (a reload of /admin/texts), where there is no window.
  onMounted(() => window.addEventListener('beforeunload', warnBeforeLeave))
  onBeforeUnmount(() => window.removeEventListener('beforeunload', warnBeforeLeave))

  // ── Entries of a type ────────────────────────────────────────────────
  const entries = reactive<Record<string, EntriesState>>({})
  const entriesRuns: Record<string, number> = {}

  function entriesOf(type: string): EntriesState {
    entries[type] ??= { rows: [], total: 0, loading: false, error: null, search: '', archived: false }
    return entries[type]
  }

  /** The first page (`more`: the next one) of a type's entries. */
  async function loadEntries(type: string, more = false) {
    const state = entriesOf(type)
    const run = (entriesRuns[type] = (entriesRuns[type] ?? 0) + 1)
    state.loading = true
    state.error = null

    await schemaChecked

    if (schemaBlocked.value) {
      state.rows = []
      state.total = 0
      state.loading = false
      return
    }

    const query: CmsTextsEntriesQuery = {
      search: state.search.trim() || null,
      archived: state.archived ? null : false,
      limit: ENTRIES_PAGE,
      offset: more ? state.rows.length : 0,
    }

    try {
      const page = await screen.entries(type, locale.value, cmsSchemaHash, query)

      if (run === entriesRuns[type]) {
        state.rows = more ? [...state.rows, ...page.entries] : page.entries
        state.total = page.total
      }
    } catch (cause) {
      if (run === entriesRuns[type]) {
        state.error = cause
      }
    } finally {
      if (run === entriesRuns[type]) {
        state.loading = false
      }
    }
  }

  /** Entries of a type for a picker (the export dialog): the first page, in the schema this screen knows. */
  async function findEntries(type: string, query: CmsTextsEntriesQuery): Promise<CmsTextsEntryRow[]> {
    await schemaChecked

    if (schemaBlocked.value) {
      return []
    }

    return (await screen.entries(type, locale.value, cmsSchemaHash, query)).entries
  }

  // ── Search ───────────────────────────────────────────────────────────
  const query = ref('')
  const searchArchived = ref(false)
  const hits = shallowRef<CmsTextsSearchHit[]>([])
  const hitsTotal = ref(0)
  const searching = ref(false)
  const searchError = shallowRef<unknown>(null)
  let searchRun = 0
  let searchTimer: ReturnType<typeof setTimeout> | null = null

  const searchActive = computed(() => query.value.trim().length >= 2)

  async function runSearch(more: boolean) {
    const run = ++searchRun
    const text = query.value.trim()

    if (text.length < 2) {
      hits.value = []
      hitsTotal.value = 0
      searching.value = false
      return
    }

    searching.value = true
    searchError.value = null

    try {
      const page = await screen.search(locale.value, text, schemaHash.value, {
        archived: searchArchived.value,
        limit: SEARCH_PAGE,
        offset: more ? hits.value.length : 0,
      })

      // An older answer than the last search typed is dropped.
      if (run === searchRun) {
        hits.value = more ? [...hits.value, ...page.hits] : page.hits
        hitsTotal.value = page.total
      }
    } catch (cause) {
      if (run === searchRun) {
        searchError.value = cause
      }
    } finally {
      if (run === searchRun) {
        searching.value = false
      }
    }
  }

  watch([query, searchArchived], () => {
    if (searchTimer) {
      clearTimeout(searchTimer)
    }

    searchRun++
    searching.value = searchActive.value
    searchTimer = setTimeout(() => void runSearch(false), SEARCH_DEBOUNCE_MS)
  })

  // ── Save to site (020-3) ─────────────────────────────────────────────
  /**
   * Every item with unpublished changes, in any language (020-3): an item goes
   * on the site whole, so the list does not depend on the language shown, the
   * search or the open group.
   */
  const drafts = shallowRef<CmsItemDraft[]>([])
  /**
   * Whether `drafts` is the latest answer: `loading` until the first one,
   * `error` when the last read failed. "Save changes to site (N)" shows N only
   * when `ready`.
   */
  const draftsStatus = ref<'loading' | 'ready' | 'error'>('loading')
  let draftsTimer: ReturnType<typeof setTimeout> | null = null

  let draftsRun = 0

  /** The items with drafts; an older answer than the last request is dropped (a save, a publication). */
  async function loadDrafts() {
    const run = ++draftsRun

    try {
      const list = await items.drafts()

      if (run === draftsRun) {
        drafts.value = list
        draftsStatus.value = 'ready'
      }
    } catch (cause) {
      if (run === draftsRun) {
        draftsStatus.value = 'error'
      }

      throw cause
    }
  }

  /** "Save changes to site (N)" follows the saves, a moment later. */
  function refreshDraftsSoon() {
    if (draftsTimer) {
      clearTimeout(draftsTimer)
    }

    draftsTimer = setTimeout(() => {
      draftsTimer = null
      void loadDrafts().catch(() => undefined)
    }, 1000)
  }

  /** The item in the list of changes, or null (no draft in any language, or the list is not known). */
  function draftOf(target: CmsTextsTarget): CmsItemDraft | null {
    const key = itemTargetKey(target)
    return drafts.value.find(draft => itemTargetKey(draft.target) === key) ?? null
  }

  /** Every text saved first; the keys of texts that are not (a publication stops). */
  async function settle(): Promise<string[]> {
    const unsaved = await autosave.settle()
    await loadDrafts()
    return unsaved
  }

  /** The screen could not reload after a write that went through: said apart from its result (C-10). */
  const refreshFailed = ref(false)

  /** Reloads what a write changed. Never throws: a failed refresh is not the failure of the write. */
  async function refreshAfterWrite() {
    const settled = await Promise.allSettled([loadDrafts(), reloadDocument(), loadCounters()])
    refreshFailed.value = settled.some(result => result.status === 'rejected')
  }

  /**
   * What a publication of each item would do (020-1): its drafts of every
   * language go with it. The markers of these previews are the only ones a
   * publication sends (C-7, `review-previews.ts`): the review of every item
   * with changes (`review`), the only way to the site from Texts.
   */
  const review = createReviewPreviews<CmsTextsTarget, CmsItemPreview>({
    load: targets => items.preview(targets, cmsSchemaHash),
    key: itemTargetKey,
    targetOf: preview => preview.target,
    markerOf: preview => preview.marker,
  })

  /** Reads the previews of every item with changes (all of them, in batches). Errors stay in `review.status`. */
  function previewAll(): Promise<void> {
    return review.load(drafts.value.map(draft => draft.target))
  }

  /**
   * The open document as the server has it, once its texts are saved: the
   * marker a Discard or Restore confirms with and the languages it would
   * replace (020-1).
   */
  async function previewOpenItem(): Promise<CmsItemPreview | null> {
    const shown = loaded.value

    if (!shown) {
      return null
    }

    await settleDocument(shown.target, shown.locale)
    const [preview] = await items.preview([shown.target], cmsSchemaHash)
    return preview ?? null
  }

  /**
   * Saves the items on the site, each whole (020-1), confirmed only with the
   * markers of the previews the person saw in that review (`confirmed`):
   * never with markers read now. Without a loaded preview of every item
   * nothing is sent (`changed`). Texts publishes texts only: an item with
   * other changes is refused. The previews are spent after it: an item
   * refused as changed needs a new preview and a new confirmation. A
   * publication cut short (`interrupted`) keeps the results of what went.
   */
  async function publishWith(targets: CmsTextsTarget[]): Promise<{ results: CmsTextsActionResult[], interrupted: CmsItemPublishInterruption | null }> {
    const confirmed = review.confirmed(targets)

    if (!confirmed) {
      throw new CmsDataError('changed', 'The review has no confirmed preview of every item')
    }

    // The previews this publication spends: a review opened since keeps its own.
    const since = review.generation()
    const { results, interrupted } = await items.publish(
      confirmed.map(entry => ({ target: entry.target as CmsItemTarget, marker: entry.marker, versionId: crypto.randomUUID() })),
      cmsSchemaHash,
      'texts',
    )

    // Spent either way; after a lost answer the list of items says what is left.
    review.spend(since)
    await refreshAfterWrite()

    return {
      results: results.map(result => ({
        target: result.target,
        status: result.status === 'skipped' ? 'skipped' as const : 'published' as const,
        reason: result.reason,
      })),
      interrupted,
    }
  }

  // ── Discard and Restore ──────────────────────────────────────────────

  /** A Discard or Restore runs: the open document takes no input until it is done. */
  const busy = ref(false)

  /** Error thrown when a text of the document is not saved: the operation does not run. */
  class UnsavedTexts extends Error {}

  /**
   * Before a Discard or Restore: every write of the document has landed (a
   * late one would bring the old text back into the new draft) and none
   * failed or is in conflict (its typed text would be lost unseen).
   */
  async function settleDocument(target: CmsTextsTarget, language: string) {
    const unsaved = await autosave.settle()
    const prefix = `${language}|${itemTargetKey(target)}|`

    if (unsaved.some(key => key.startsWith(prefix))) {
      throw new UnsavedTexts()
    }
  }

  /**
   * Discards the drafts of the open document in every language (020-1: an
   * item is discarded whole; only drafts that changed texts, the server checks
   * it and says why not), confirmed with the marker of the preview the
   * question showed (`previewOpenItem`).
   */
  async function discardOpen(marker: string): Promise<CmsTextsActionResult | null> {
    const shown = loaded.value

    if (!shown || documentLoading.value) {
      return null
    }

    const { target, locale: language } = shown
    busy.value = true

    try {
      await settleDocument(target, language)

      try {
        // Anything written since the question (another person, a late save) refuses it: `changed`.
        await items.discard(target, marker, { schemaHash: cmsSchemaHash, source: 'texts' })
        return { target, status: 'discarded', reason: null }
      } catch (cause) {
        const reason = itemRefusalOf(cause)

        if (reason) {
          return { target, status: 'skipped', reason }
        }

        throw cause
      }
    } finally {
      await Promise.all([reloadDocument(), loadDrafts().catch(() => undefined)])
      refreshCountersSoon(target)
      busy.value = false
    }
  }

  /** The history of the open group of site texts (020-7): versions of every language, newest first. */
  function groupVersions(after: Pick<CmsItemVersion, 'createdAt' | 'revision'> | null = null) {
    const shown = loaded.value
    return shown && 'texts' in shown.target ? items.versions(shown.target, after) : Promise.resolve({ versions: [], total: 0 })
  }

  /**
   * A publication of the open group back into its drafts (C-120; 020-1: a
   * version restores every language it holds): nothing goes live; drafts
   * there are replaced only when `replaceDraft` (confirmed).
   */
  async function restoreGroup(revisionId: string, replaceDraft: boolean, marker: string) {
    const shown = loaded.value

    if (!shown || !('texts' in shown.target) || documentLoading.value) {
      return
    }

    const target = shown.target
    busy.value = true

    try {
      await settleDocument(target, shown.locale)
      // Confirmed with the state the dialog showed: a draft written since refuses it (`changed`).
      await items.restore(target, revisionId, marker, { schemaHash: cmsSchemaHash, replaceDrafts: replaceDraft })
    } finally {
      await Promise.all([reloadDocument(), loadDrafts().catch(() => undefined)])
      refreshCountersSoon(target)
      busy.value = false
    }
  }

  // ── Start ────────────────────────────────────────────────────────────
  /** The status of the schema, asked again when `fresh` (an export must not rely on an old answer). */
  async function ensureSchema(fresh = false): Promise<AdminSchemaStatus> {
    const status = await ensureCmsSchema(documents, { fresh })
    schema.value = status
    return status
  }

  /** What the first load (or a retry) failed on: the screen says so and offers Retry (C-18). */
  const startError = shallowRef<unknown>(null)

  async function start(first: string | null) {
    startError.value = null

    try {
      await ensureSchema()
    } catch {
      schema.value = 'unavailable'
    }

    schemaKnown()

    const results = await Promise.allSettled([loadRegistry(), loadCounters(first), loadDrafts()])
    const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
    startError.value = failed ? failed.reason : null
  }

  // A language switch: counters, the document and the search of that language.
  // The items with changes are the same in every language (020-3): not read again.
  watch(locale, () => {
    void loadCounters().catch(cause => (startError.value = cause))
    void reloadDocument()

    for (const type of Object.keys(entries)) {
      void loadEntries(type)
    }

    if (searchActive.value) {
      void runSearch(false)
    }
  })

  return {
    translating,
    schema,
    schemaHash,
    schemaBlocked,
    counters,
    countingTypes,
    loadCounters,
    ensureSchema,
    refreshAfterWrite,
    refreshFailed,
    startError,
    loaded,
    pages,
    loadRegistry,
    patterns,
    loadPatterns,
    document,
    documentTarget,
    documentLoading,
    documentError,
    openDocument,
    reloadDocument,
    autosave,
    storedOf,
    valueOf,
    change,
    flush,
    stateOf,
    keyOf,
    saveState,
    documentSaveState,
    documentRetryable,
    retryFailed,
    entries,
    entriesOf,
    loadEntries,
    findEntries,
    query,
    searchArchived,
    searchActive,
    hits,
    hitsTotal,
    searching,
    searchError,
    loadMoreHits: () => runSearch(true),
    retrySearch: () => runSearch(false),
    drafts,
    draftsStatus,
    draftOf,
    loadDrafts,
    settle,
    /** Every item with changes: its previews, read when "Save changes to site" opens. */
    review,
    previewAll,
    publishAll: publishWith,
    /** The open item: the preview a Discard or a Restore confirms with. */
    previewOpenItem,
    discardOpen,
    groupVersions,
    restoreGroup,
    busy,
    isUnsavedTexts: (cause: unknown) => cause instanceof UnsavedTexts,
    start,
  }
}
