import { computed } from 'vue'
import { until } from '@vueuse/core'
import type { CmsPage } from '../types/pages'
import type { CmsEntry } from '../types/entries'
import type { CmsEditorEntryBinding, CmsEditorPageBinding } from './context'
import type { EditorEngine } from './engine'
import type { createDocumentRepository } from './document-repository'

/** The entry an Edit Mode session was opened for (`?entry=<id>`). */
export interface OpenedEntry {
  id: string
  type: string
  prefix: string
  requireSlug: boolean
}

/**
 * The first useCmsPage inside the edited page binds the Engine (C-60). Any
 * other key on the same page gets null: useCmsPage then reads it like the
 * public site, read-only. Shared by Edit Mode and its discovery mode.
 */
export function bindPageTo(engine: EditorEngine, key: string, opened: OpenedEntry | null | undefined): CmsEditorPageBinding | null {
  const bound = engine.entity.value

  // Opened for an entry: the entry is what this session edits; a page key on
  // the same route reads like the public site.
  if (opened) {
    return null
  }

  if (bound && bound.key !== key) {
    if (import.meta.dev) {
      console.warn(`[cms] Edit Mode edits "${bound.key}"; "${key}" on the same page is shown read-only.`)
    }

    return null
  }

  if (!bound) {
    void engine.load(key)
  }

  const page = computed<CmsPage | null>(() => engine.status.value === 'ready'
    ? {
        key,
        locale: engine.locale.value ?? '',
        content: engine.document.value,
        publishedAt: engine.publishedAt.value ?? '',
        media: engine.media.value,
        defaultLocale: engine.defaultLocale.value ?? '',
        // The editor shows the locale being edited, translated or not.
        translated: true,
        locales: [],
      }
    : null)
  const pending = computed(() => engine.status.value === 'loading' || engine.status.value === 'idle')
  const error = computed(() => (engine.loadError.value as Error | null) ?? null)

  return {
    page,
    pending,
    error,
    // Re-reads content; the lock and unsaved changes stay.
    refresh: () => engine.reload(),
    ready: until(pending).toBe(false).then(() => undefined),
  }
}

/**
 * useCmsEntry of the entry this session was opened for binds the Engine to it
 * (by id, whatever slug the route has). Another type, or an entry while
 * another document is bound: null, read like the public site.
 */
export function bindEntryTo(
  engine: EditorEngine,
  documents: ReturnType<typeof createDocumentRepository>,
  type: string,
  opened: OpenedEntry | null | undefined,
): CmsEditorEntryBinding | null {
  if (!opened || opened.type !== type) {
    return null
  }

  const bound = engine.entity.value

  if (bound && bound.key !== opened.id) {
    return null
  }

  if (!bound) {
    documents.edit({ kind: 'entry', type, requireSlug: opened.requireSlug })
    void engine.load(opened.id)
  }

  const entry = computed<CmsEntry | null>(() => {
    if (engine.status.value !== 'ready') {
      return null
    }

    const slug = engine.get('slug')

    return {
      id: opened.id,
      type,
      locale: engine.locale.value ?? '',
      defaultLocale: engine.defaultLocale.value ?? '',
      content: engine.document.value,
      publishedAt: engine.publishedAt.value ?? '',
      firstPublishedAt: null,
      media: engine.media.value,
      // The editor shows the locale being edited, translated or not.
      translated: true,
      slug: typeof slug === 'string' ? slug : null,
      slugs: {},
    }
  })
  const pending = computed(() => engine.status.value === 'loading' || engine.status.value === 'idle')
  const error = computed(() => (engine.loadError.value as Error | null) ?? null)

  return {
    entry,
    pending,
    error,
    refresh: () => engine.reload(),
    ready: until(pending).toBe(false).then(() => undefined),
  }
}
