import type { H3Event } from 'h3'
import { toCmsDataError } from '../supabase'

/** A translatable field of a page as Edit Mode registered it (C-84). */
export interface RegisteredField {
  address: string
  kind: string
  label: string | null
  defaultText: string | null
  /** Block of the page (its heading), for grouping. */
  section: string | null
  /** Order on the page. */
  position: number | null
  /** Element of the field, e.g. `h2`. */
  tag: string | null
  /** Number of the collection item the field is in (1-based). */
  item: number | null
}

export interface RegisteredPage {
  key: string
  /** Site path the page was opened at in Edit Mode, for links back to it. */
  editPath: string | null
  fields: RegisteredField[]
}

/** Stored content of a page in one locale: draft and published, either may be missing. */
interface PageRow {
  key: string
  edit_path: string | null
  /** Fields belong to the document (014): page → document → fields. */
  document: { fields: {
    address: string
    kind: string
    label: string | null
    default_text: string | null
    section: string | null
    position: number | null
    tag: string | null
    item: number | null
  }[] | null } | null
}


async function getAuthClient(request?: H3Event) {
  const { getSupabaseAuthClient } = await import('../supabase-auth')
  return getSupabaseAuthClient(request)
}

/**
 * Reads for the Texts screen (C-86): the field registry and the stored
 * content of pages in the languages shown. Writes go through
 * `texts-documents.repository` (`cms_texts_set`).
 */
export function createTextsRepository(request?: H3Event) {
  /** Pages the database knows, with the translatable fields registered for them. */
  async function listPages(): Promise<RegisteredPage[]> {
    const { data, error } = await (await getAuthClient(request))
      .from('cms_pages')
      .select('key, edit_path, document:cms_documents!inner(fields:cms_page_fields(address, kind, label, default_text, section, position, tag, item))')
      .order('key')
      .returns<PageRow[]>()

    if (error) {
      throw toCmsDataError(error, 'Failed to load the texts of pages')
    }

    // Pages without fields too: a declared page is shown before discovery (010c-2).
    return data
      .map(row => ({
        key: row.key,
        editPath: row.edit_path,
        fields: (row.document?.fields ?? [])
          .map(field => ({
            address: field.address,
            kind: field.kind,
            label: field.label,
            defaultText: field.default_text,
            section: field.section,
            position: field.position,
            tag: field.tag,
            item: field.item,
          }))
          // As on the page; fields registered before positions existed go last.
          .sort((a, b) => (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER)
            || (a.address < b.address ? -1 : a.address > b.address ? 1 : 0)),
      }))
  }

  return { listPages }
}
