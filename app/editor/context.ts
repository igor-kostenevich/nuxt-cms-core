import { hasInjectionContext, inject, type InjectionKey } from 'vue'
import type { CmsPage } from '../types/pages'
import type { CmsEntry } from '../types/entries'
import type { EditorEngine } from './engine'
import type { EditorView } from './view'

/**
 * The only editor module the Public Runtime imports. It holds injection keys
 * and types, nothing that runs: primitives check `inject(CMS_EDITOR, null)` and
 * load their editable branch through `import()` only when it is present
 * (MASTER_PLAN C-21, R-04).
 */

export interface CmsEditorPageBinding {
  page: Readonly<{ value: CmsPage | null }>
  pending: Readonly<{ value: boolean }>
  error: Readonly<{ value: Error | null | undefined }>
  refresh: () => Promise<void>
  ready: Promise<void>
}

/** useCmsEntry in Edit Mode of its entry (014): the entry comes from the Engine. */
export interface CmsEditorEntryBinding {
  entry: Readonly<{ value: CmsEntry | null }>
  pending: Readonly<{ value: boolean }>
  error: Readonly<{ value: Error | null | undefined }>
  refresh: () => Promise<void>
  ready: Promise<void>
}

export interface CmsEditorContext {
  engine: EditorEngine
  view: EditorView
  /**
   * Called by useCmsPage in Edit Mode: the page's content comes from the Engine.
   * Null for a second key on the page: it reads published content like the
   * public site, and its primitives stay public.
   */
  bindPage: (key: string) => CmsEditorPageBinding | null
  /**
   * Called by useCmsEntry in Edit Mode: when the session edits an entry of this
   * type (opened by its id, `?entry=`), the entry comes from the Engine. Null
   * otherwise: the entry is read like the public site (its fields are another
   * document's, read-only here, 014 §7).
   */
  bindEntry: (type: string) => CmsEditorEntryBinding | null
  /**
   * The page is rendered by field discovery (010c-2) in a hidden frame of the
   * admin, only for its fields to register: nothing is edited or saved. Client
   * code with side effects (a chat widget, a tracker) can skip them; the frame
   * also marks `<html data-cms-discovering>`.
   */
  discovering?: boolean
}

/**
 * Edit Mode inside the edited page: primitives and useCmsPage switch to the
 * editor. Provided by EditedRoute only, so the Client's layout (header,
 * footer) stays plain code (MASTER_PLAN C-63).
 */
export const CMS_EDITOR: InjectionKey<CmsEditorContext | null> = Symbol('cms-editor')

/** The same context for the editor's own UI (toolbar, overlay, panels). */
export const CMS_EDITOR_UI: InjectionKey<CmsEditorContext> = Symbol('cms-editor-shell')

/** Address prefix of the enclosing collection item, e.g. `services.k3f9`. */
export const CMS_FIELD_SCOPE: InjectionKey<string> = Symbol('cms-field-scope')

/** The editor context when the component renders inside the edited page, else null. */
export function injectCmsEditor(): CmsEditorContext | null {
  return hasInjectionContext() ? inject(CMS_EDITOR, null) : null
}

/**
 * Where useCmsText reads site texts in Edit Mode (010c, C-120): the working
 * state (drafts win, hidden languages included) instead of what is
 * published, so header, footer and forms show changes before Publish. Edit
 * Mode renders in the browser only, so drafts never reach an SSR payload.
 * Provided by EditorRoot above the Client's layout; null on the public site.
 */
export interface CmsSiteTextsSource {
  load: (locale: string | null) => Promise<Record<string, string>>
}

export const CMS_SITE_TEXTS_SOURCE: InjectionKey<CmsSiteTextsSource | null> = Symbol('cms-site-texts-source')

/** The site texts source of Edit Mode, else null. */
export function injectCmsSiteTextsSource(): CmsSiteTextsSource | null {
  return hasInjectionContext() ? inject(CMS_SITE_TEXTS_SOURCE, null) : null
}
