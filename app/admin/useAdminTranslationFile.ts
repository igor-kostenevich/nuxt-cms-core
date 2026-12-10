import { shallowRef } from 'vue'
import { cmsContent } from '#cms/content'
import { cmsTexts } from '#cms/texts'
import { CmsDataError } from '../data/errors'
import type { CmsFieldsTarget } from '../data/repositories/field-discovery.repository'
import { createItemsRepository, type CmsItemPreview } from '../data/repositories/items.repository'
import type { CmsTextsTarget } from '../data/repositories/texts-documents.repository'
import {
  createTextsFileRepository,
  type CmsTextsApplyResult,
  type CmsTextsExportRow,
  type CmsTextsImportItemResult,
  type CmsTextsImportPublishDoc,
  type CmsTextsImportRow,
  type CmsTextsSelection,
} from '../data/repositories/texts-file.repository'
import { createReviewPreviews } from './review-previews'
import { cmsSchemaHash } from './schema-sync'
import { contentLabel } from './content-label'
import { rowSources, humanize, metaOf, textName } from './texts-rows'
import { itemTargetKey } from './texts-status'
import { settleDiscovery, type DiscoveryResult } from './discovery'
import type { useAdminDiscovery } from './useAdminDiscovery'
import type { useAdminTextsScreen } from './useAdminTextsScreen'
import { writeCsv } from './translation-file/csv'
import {
  BATCH_LIMITS,
  byDocument,
  cellOf,
  chunkRows,
  chunkRowsByDocument,
  FILE_LIMITS,
  formatId,
  planBatches,
  readTranslationFile,
  typeRow,
  type ImportProblem,
  type Leaf,
  type RawRow,
  type ReadFile,
} from './translation-file/file'
import { categoryOf, plannedReport, reportToCsv, willWrite, type ItemPlan, type ReportRow, type ReviewRow } from './translation-file/review'

/**
 * Translation file of the Texts screen (010c-4, C-124, C-125). Export:
 * pending texts saved, discovery of the chosen pages and types current (or
 * an explicit, listed incomplete export), rows from the server, a CSV.
 * Import: Upload (the file read here) → Review (the server checks each row,
 * nothing written) → Apply (batches of documents, one request each, checked
 * again under each document's mutex) → a report of what Apply did. Into the
 * drafts, or (an owner or admin who chose it, 020-6) into the drafts and, for
 * the items whose Review was clean, onto the site. Admin chunk only: CSV and
 * HTML parsers load with it.
 */

type Screen = ReturnType<typeof useAdminTextsScreen>
type Discovery = ReturnType<typeof useAdminDiscovery>
type Translate = (key: string, params?: Record<string, string | number>) => string

const EXPORT_PAGE_DOCS = 200
const RETRIES = 2
/** A scan holds its lease for 60 s (`cms_fields_discover_claim`): a busy target is waited for that long, no longer. */
const BUSY_WAIT_MS = 65_000
const BUSY_POLL_MS = 2_000

/** Not saved texts on the screen: Export and Import do not start. */
export class UnsavedTextsError extends Error {}

/** The export would pass what an import accepts: choose less. */
export class ExportTooLargeError extends Error {
  constructor(public readonly rows: number, public readonly bytes: number) {
    super('The export is larger than an import accepts')
  }
}

/** The schema of the site is not this build's: entries and site texts cannot be exported (pages can). */
export class ExportSchemaError extends Error {
  constructor(public readonly status: 'unavailable' | 'stale') {
    super('The schema is not current')
  }
}

/** The person closed the dialog or left: the work stops at the next step. */
export class CancelledError extends Error {}

/** Another import is running in this tab. */
export class ImportRunningError extends Error {}

/** Raised on `cancel()`: a long operation checks it between requests. */
export interface CancelSignal {
  cancelled: boolean
}

export type ReviewPhase = 'kinds' | 'check'

export type { ItemPlan, ReportRow, ReviewRow }

/** Items of an import with publication per request (the server takes at most 20), within the limits of Apply. */
const PUBLISH_BATCH_LIMITS = { ...BATCH_LIMITS, docs: 20 }

function check(signal: CancelSignal) {
  if (signal.cancelled) {
    throw new CancelledError()
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function useAdminTranslationFile(screen: Screen, discovery: Discovery, t: Translate, adminLocale: () => string) {
  const repository = createTextsFileRepository()
  const items = createItemsRepository()

  /**
   * The previews of the items an import would save to the site (020-6): what
   * Review shows and the only markers a publication sends (C-7). Read after
   * the rows are checked, only for who may publish; a failure leaves "Import
   * into drafts" as it is.
   */
  const siteReview = createReviewPreviews<CmsTextsTarget, CmsItemPreview>({
    load: targets => items.preview(targets, cmsSchemaHash),
    key: itemTargetKey,
    targetOf: preview => preview.target,
    markerOf: preview => preview.marker,
  })

  /** The names of the items of a file (an entry by its title): what the plan and the report call them. */
  const itemLabels = shallowRef(new Map<string, string>())

  /**
   * Reads the previews of every item with a row Review could write (with
   * Overwrite or not), and their names. A failure of the names leaves the
   * names of their types; never the previews.
   */
  function previewItems(reviewed: readonly ReviewRow[]): Promise<void> {
    const targets = new Map<string, CmsTextsTarget>()

    for (const row of reviewed) {
      if (row.leaf && (row.status === 'ready' || row.status === 'exists')) {
        targets.set(itemTargetKey(row.target), row.target)
      }
    }

    void items.labels([...targets.values()])
      .then((list) => {
        itemLabels.value = new Map(list.filter(entry => entry.label).map(entry => [itemTargetKey(entry.target), entry.label!]))
      })
      .catch(() => undefined)

    return siteReview.load([...targets.values()])
  }

  async function settled() {
    if ((await screen.autosave.settle()).length > 0) {
      throw new UnsavedTextsError()
    }
  }

  // ── Context: what a person (or an AI) reads beside a text ─────────────

  function documentLabel(row: CmsTextsExportRow): string {
    if (row.kind === 'page') {
      const page = cmsContent.pages.find(item => 'page' in row.target && item.key === row.target.page)
      return t('cms.texts.file.contextPage', { name: contentLabel(page?.label, adminLocale()) || row.title || '' })
    }

    if (row.kind === 'texts') {
      return t('cms.texts.file.contextTexts', { name: humanize(row.title ?? '') })
    }

    const type = cmsContent.types.find(item => item.key === row.entryType)
    return `${contentLabel(type?.label, adminLocale()) || row.entryType} · «${row.title ?? ''}»`
  }

  /** The same metadata as the rows of the screen: one builder (`rowSources`), so the file and the table name a text alike. */
  function sourcesOf(row: CmsTextsExportRow) {
    return rowSources(
      { kind: row.kind, pageKey: 'page' in row.target ? row.target.page : null, entryType: row.entryType },
      {
        pages: screen.pages.value,
        patterns: screen.patterns,
        texts: cmsTexts,
        types: cmsContent.types,
        t,
        label: label => contentLabel(label as never, adminLocale()),
      },
    )
  }

  function contextOf(row: CmsTextsExportRow): string {
    const meta = metaOf({ kind: row.kind }, row, 0, sourcesOf(row))
    const parts = [documentLabel(row), meta.section, textName(row.kind, { unit: row, meta }, t)]

    if (row.kind === 'texts' && meta.context) {
      parts.push(row.address)
    }

    if (row.leaf === 'rich') {
      parts.push(t('cms.texts.file.contextRich'))
    } else if (row.maxLength && row.maxLength < 2000) {
      parts.push(t('cms.texts.file.contextMax', { max: row.maxLength }))
    }

    return parts.filter(Boolean).join(' · ')
  }

  // ── Export ───────────────────────────────────────────────────────────

  /** Targets of discovery for a selection: declared pages and types with a route. */
  function discoveryTargets(selection: CmsTextsSelection): CmsFieldsTarget[] {
    const pages = selection.pages === '*'
      ? cmsContent.pages.map(page => page.key)
      : (selection.pages ?? []).filter(key => cmsContent.pages.some(page => page.key === key))
    const types = Object.keys(selection.types ?? {}).filter(key => cmsContent.types.find(type => type.key === key)?.route)
    return [...pages.map(page => ({ page })), ...types.map(type => ({ type }))]
  }

  /**
   * Before an export: texts saved, then the fields of the chosen pages and
   * types made current (`settleDiscovery`: the agreed order of 010c-4, S-6).
   * Returns what is still not current, with why; nothing is exported silently
   * without it. Waiting stops when the dialog closes (`signal`).
   */
  async function prepareExport(selection: CmsTextsSelection, signal: CancelSignal): Promise<DiscoveryResult[]> {
    await settled()
    check(signal)

    return settleDiscovery(discoveryTargets(selection), {
      ensure: targets => discovery.ensure(targets),
      state: () => discovery.state(),
      sleep,
      now: () => Date.now(),
      check: () => check(signal),
    }, { busyWaitMs: BUSY_WAIT_MS, pollMs: BUSY_POLL_MS })
  }

  /** Builds the file. Never cuts it: past the import limits it stops and says so. */
  async function runExport(
    locale: string,
    selection: CmsTextsSelection,
    onlyUntranslated: boolean,
    onProgress: (docs: number) => void,
    signal: CancelSignal,
  ): Promise<{ csv: string, rows: number }> {
    // Entries and site texts need the schema this build declares, current in the database now
    // (not as it was when the tab opened): without it they would be left out of the file unseen.
    const needsSchema = Boolean(selection.texts && selection.texts.length > 0) || Object.keys(selection.types ?? {}).length > 0
    let schemaHash = screen.schemaHash.value

    if (needsSchema) {
      const status = await screen.ensureSchema(true)

      if (status !== 'ready') {
        throw new ExportSchemaError(status)
      }

      schemaHash = screen.schemaHash.value
    }

    // The registry and the patterns as discovery left them just now (not as they were when the screen opened).
    await screen.loadRegistry()

    for (const type of Object.keys(selection.types ?? {})) {
      await screen.loadPatterns(type, true)
    }

    const rows: CmsTextsExportRow[] = []
    let cursor: string | null = null
    let docs = 0

    do {
      const page = await repository.exportPage(locale, selection, onlyUntranslated, schemaHash, cursor, EXPORT_PAGE_DOCS)
      check(signal)
      rows.push(...page.rows)
      docs += page.docs
      cursor = page.next
      onProgress(docs)

      if (rows.length > FILE_LIMITS.rows) {
        throw new ExportTooLargeError(rows.length, 0)
      }
    } while (cursor)

    const csv = writeCsv([
      ['id', 'context', 'original', locale],
      ...rows.map(row => [formatId(row.target, row.address), contextOf(row), cellOf(row.original), cellOf(row.translation)]),
    ])
    const bytes = new TextEncoder().encode(csv).length

    if (bytes > FILE_LIMITS.bytes) {
      throw new ExportTooLargeError(rows.length, bytes)
    }

    return { csv, rows: rows.length }
  }

  // ── Import ───────────────────────────────────────────────────────────

  /** Reads the file (cells only; nothing is read as HTML before the server says what each field is). */
  function readFile(text: string, languages: readonly string[]): ReadFile {
    return readTranslationFile(text, languages)
  }

  /**
   * Review. The kind of every field with a translation comes from the server
   * in batches (never from a cell, never row by row); a row is read as that
   * kind, then the server checks each row (original, translation now, the
   * rules) without writing. Nothing is converted to another kind: a field
   * that changed kind, or is gone, is a row with that status.
   */
  async function review(
    file: ReadFile,
    onProgress: (phase: ReviewPhase, done: number, total: number) => void,
    signal: CancelSignal,
  ): Promise<ReviewRow[]> {
    const locale = file.locale!
    const rows: ReviewRow[] = []
    const reviewRow = (raw: RawRow, extra: Partial<ReviewRow> & Pick<ReviewRow, 'status'>): ReviewRow => ({
      line: raw.line, id: raw.id, context: raw.context, target: raw.target, address: raw.address,
      leaf: null, original: raw.originalCell, value: null, previous: null, reason: null, ...extra,
    })

    for (const problem of file.problems) {
      rows.push({
        line: problem.line, id: problem.id ?? '', context: '', target: { page: '' }, address: '', leaf: null, original: null, value: null, previous: null,
        status: 'file', reason: problem.code, params: problem.params ?? null,
      })
    }

    // Pages judge themselves; entries and site texts by the schema this build declares (null: not current, they are refused as `schema`).
    const schemaHash = screen.schemaHash.value

    // 1. Rows with a translation: the kind of their field.
    const withValue = file.rows.filter(raw => raw.valueCell.trim() !== '')
    const kinds = new Map<number, { leaf?: Leaf, status?: string }>()

    let kindsDone = 0

    for (const part of chunkRows(withValue.map(raw => ({ i: raw.line, target: raw.target, address: raw.address })))) {
      check(signal)

      for (const result of await repository.kinds(locale, part, schemaHash)) {
        kinds.set(result.i, result)
      }

      kindsDone += part.length
      onProgress('kinds', kindsDone, withValue.length)
    }

    // 2. Read each row as the kind of its field.
    const toCheck: Extract<ReturnType<typeof typeRow>, { leaf: Leaf }>[] = []

    for (const raw of file.rows) {
      if (raw.valueCell.trim() === '') {
        rows.push(reviewRow(raw, { status: 'empty' }))
        continue
      }

      const kind = kinds.get(raw.line)

      if (!kind?.leaf) {
        rows.push(reviewRow(raw, { status: (kind?.status ?? 'not_found') as ReviewRow['status'] }))
        continue
      }

      const row = typeRow(raw, kind.leaf)

      if ('code' in row) {
        rows.push(reviewRow(raw, { status: 'file', reason: row.code, params: row.params ?? null }))
      } else {
        toCheck.push(row)
      }
    }

    // 3. The server checks each row: original, translation now, the rules.
    const byLine = new Map(toCheck.map(row => [row.line, row]))

    let checked = 0

    // In requests of about 1000 rows and 3 MB, a document whole (the limit of its texts is counted per request).
    for (const part of chunkRowsByDocument(toCheck.map(row => ({
      i: row.line, target: row.target, address: row.address, leaf: row.leaf, original: row.original, value: row.value,
    })))) {
      check(signal)

      for (const result of await repository.check(locale, part, schemaHash)) {
        const row = byLine.get(result.i)!

        rows.push(reviewRow(row, {
          status: result.status,
          leaf: row.leaf, original: row.original, value: row.value,
          previous: result.previous ?? null, reason: result.reason ?? null,
        }))
      }

      checked += part.length
      onProgress('check', checked, toCheck.length)
    }

    return rows.sort((a, b) => a.line - b.line)
  }

  /**
   * Whether a failed request may have been committed: a network failure or an
   * unknown answer. A refusal the server gave (the schema changed, no rights,
   * a language gone) rolled the batch back.
   */
  function unconfirmed(cause: unknown): boolean {
    return !(cause instanceof CmsDataError) || cause.code === 'unknown'
  }

  let importing = false

  /**
   * Apply: the rows Review planned to write, by document, in batches; each
   * batch one request and one transaction, checked again under each
   * document's mutex (a change since Review, Overwrite or not, is a conflict).
   * A request without an answer is sent again (a repeated batch is
   * `already_applied`); one that never answers stays `unconfirmed`: it may
   * have been committed, so it is neither a success nor a failure, and
   * importing the file again is safe. A refusal (schema changed, language
   * gone, no rights) stops the rest as `not_sent`. Local editing waits
   * (`busy`); afterwards the screen reads what is stored.
   */
  async function apply(
    locale: string,
    reviewed: readonly ReviewRow[],
    overwrite: boolean,
    onProgress: (done: number, total: number, batch: number, batches: number) => void,
    signal: CancelSignal,
    /** The plans of Review when the person chose "Import and save to the site": the items planned `site` go on the site. */
    plans: readonly ItemPlan[] | null = null,
  ): Promise<{ report: ReportRow[], items: Array<CmsTextsImportItemResult & { key: string }>, stopped: unknown, refreshFailed: boolean }> {
    if (importing) {
      throw new ImportRunningError()
    }

    importing = true
    const report: ReportRow[] = []
    const itemResults: Array<CmsTextsImportItemResult & { key: string }> = []
    const byLine = new Map(reviewed.map(row => [row.line, row]))
    const idOf = (line: number) => byLine.get(line)?.id || null
    let stopped: unknown = null
    // What the batches are judged by: the schema, only when it is this build's (pages need none, the rest were refused at Review).
    const schemaHash = screen.schemaHash.value

    screen.busy.value = true

    try {
      await settled()

      const planned = reviewed.filter(row => willWrite(row, overwrite) && row.leaf)
      const plannedSet = new Set(planned)

      for (const row of reviewed) {
        if (!plannedSet.has(row)) {
          report.push(plannedReport(row))
        }
      }

      const docs = byDocument(planned).map(doc => ({
        target: doc.target,
        rows: doc.rows.map((row): CmsTextsImportRow => ({
          i: row.line, address: row.address, leaf: row.leaf!, original: row.original, value: row.value, previous: row.previous,
        })),
      }))
      // The items going to the site, each confirmed with the marker of the preview Review showed
      // (C-7: never one read now) and a version id made once, kept for every retry.
      const sitePlans = (plans ?? []).filter(plan => plan.status === 'site')
      const markers = new Map<string, string>()

      if (sitePlans.length > 0) {
        const confirmed = siteReview.confirmed(sitePlans.map(plan => plan.target))

        if (!confirmed) {
          throw new CmsDataError('changed', 'Review has no confirmed preview of every item to save to the site')
        }

        for (const entry of confirmed) {
          markers.set(itemTargetKey(entry.target), entry.marker)
        }
      }

      const siteDocs: CmsTextsImportPublishDoc[] = docs
        .filter(doc => markers.has(itemTargetKey(doc.target)))
        .map(doc => ({ ...doc, marker: markers.get(itemTargetKey(doc.target))!, versionId: crypto.randomUUID() }))
      const draftDocs = docs.filter(doc => !markers.has(itemTargetKey(doc.target)))
      const site = planBatches(siteDocs, PUBLISH_BATCH_LIMITS)
      const drafts = planBatches(draftDocs, BATCH_LIMITS)
      const batches: Array<Array<typeof docs[number] | CmsTextsImportPublishDoc>> = [...site.batches, ...drafts.batches]
      const publishing = new Set<unknown>(site.batches)
      const tooLarge = [...site.tooLarge, ...drafts.tooLarge]

      for (const doc of tooLarge) {
        for (const row of doc.rows) {
          report.push({ line: row.i, id: idOf(row.i), status: 'failed', reason: 'too_large', detail: null })
        }
      }

      const notSent = (batch: typeof batches[number], status: 'not_sent' | 'unconfirmed') => {
        for (const row of batch.flatMap(doc => doc.rows)) {
          report.push({ line: row.i, id: idOf(row.i), status, reason: status === 'unconfirmed' ? 'no_answer' : 'stopped', detail: null })
        }
      }

      let done = 0
      const total = planned.length
      onProgress(0, total, 0, batches.length)

      for (const [index, batch] of batches.entries()) {
        if (stopped || signal.cancelled) {
          notSent(batch, 'not_sent')
          continue
        }

        // What Apply answered; a row of an item that went on the site is `published`.
        let results: Array<Omit<CmsTextsApplyResult, 'status'> & { status: ReportRow['status'] }> | null = null

        for (let attempt = 0; attempt <= RETRIES && !results && !stopped; attempt++) {
          try {
            if (publishing.has(batch)) {
              // The same version ids on a retry: a publication that went through is recognised.
              const answer = await repository.importPublish(locale, batch as CmsTextsImportPublishDoc[], overwrite, schemaHash)
              const live = new Set<string>()

              for (const item of answer.items) {
                const key = itemTargetKey(item.target)
                itemResults.push({ ...item, key })

                if (item.status === 'published' || item.status === 'already_published') {
                  live.add(key)
                }
              }

              const keyOfLine = new Map(batch.flatMap(doc => doc.rows.map(row => [row.i, itemTargetKey(doc.target)] as const)))
              results = answer.rows.map(row => (live.has(keyOfLine.get(row.i) ?? '') && (row.status === 'applied' || row.status === 'already_applied')
                ? { ...row, status: 'published' as const }
                : row))
            } else {
              results = await repository.apply(locale, batch as typeof docs, overwrite, schemaHash)
            }
          } catch (cause) {
            if (!unconfirmed(cause)) {
              stopped = cause
            } else if (attempt === RETRIES) {
              stopped = cause
            } else {
              await sleep(500 * (attempt + 1))
            }
          }
        }

        if (!results) {
          // No answer after the retries: it may have been written; a refusal was not.
          notSent(batch, unconfirmed(stopped) ? 'unconfirmed' : 'not_sent')
          continue
        }

        for (const result of results) {
          // A rule of a value, or the SQLSTATE of an error: codes, never the text of a server error.
          report.push({ line: result.i, id: idOf(result.i), status: result.status, reason: result.reason ?? null, detail: result.rule ?? result.code ?? null })
        }

        done += batch.reduce((sum, doc) => sum + doc.rows.length, 0)
        onProgress(done, total, index + 1, batches.length)
      }
    } catch (cause) {
      stopped = cause
    } finally {
      importing = false
      // The previews of this Review are spent: a new import needs a new Review.
      siteReview.reset()
      screen.busy.value = false
      // What is stored now: the open document, counters, Publish changes.
      screen.autosave.forgetSaved('')
      // A refresh that fails is not the failure of an import that went through: said apart.
      await screen.refreshAfterWrite()
    }

    report.sort((a, b) => a.line - b.line)
    return { report, items: itemResults, stopped, refreshFailed: screen.refreshFailed.value }
  }

  return { prepareExport, runExport, readFile, review, previewItems, siteReview, itemLabels, apply, discoveryTargets }
}

export function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export type { CmsTextsTarget, ImportProblem, Leaf }
export { categoryOf, reportToCsv, willWrite }
