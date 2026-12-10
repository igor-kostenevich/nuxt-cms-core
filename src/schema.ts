/**
 * The server's copy of the declarations (010c-1, MASTER_PLAN C-121).
 *
 * What a text write may change is decided by the Client Project's
 * declarations: the fields of entry types (cms.content.ts) and the keys of
 * site texts (cms.texts.ts). The module builds this spec at build time; the
 * server route `POST /api/cms/schema/sync` writes it to `cms_schema` with the
 * secret key, and the admin compares its hash and build with the stored ones.
 * Only what the database needs is kept: field types, maxLength, required,
 * and the texts from code of site texts (search and counters, 010c-3).
 */
import type { CmsContentType } from './content'
import type { CmsText } from './texts'

export interface CmsSchemaField {
  type: string
  maxLength?: number
  required?: boolean
}

export interface CmsSchemaSpec {
  /**
   * `reserved` (020): the addresses of static pages next to the route of a type
   * (`/blog/archive` for `/blog/[slug]`), which no entry of the type may take.
   * Only present when there are some, so the spec of a site without them stays
   * the same.
   */
  types: Record<string, { route: boolean, fields: Record<string, CmsSchemaField> | null, reserved?: string[] }>
  /** Keys of site texts in the order of cms.texts.ts. */
  texts: string[]
  /**
   * Texts from code of site texts, in the default language (010c-3): the
   * original the Texts screen searches and counts while nothing overrides it.
   * Never written into content documents.
   */
  textDefaults: Record<string, string>
}

export function buildCmsSchemaSpec(
  types: readonly CmsContentType[],
  texts: readonly CmsText[],
  reserved: Readonly<Record<string, readonly string[]>> = {},
): CmsSchemaSpec {
  return {
    types: Object.fromEntries(types.map(type => [type.key, {
      route: type.route !== null,
      ...(type.route !== null && (reserved[type.key]?.length ?? 0) > 0 ? { reserved: [...reserved[type.key]!].sort() } : {}),
      fields: type.fields
        ? Object.fromEntries(Object.entries(type.fields).map(([key, field]) => {
            const entry: CmsSchemaField = { type: field.type }
            const maxLength = (field as { maxLength?: unknown }).maxLength

            if (typeof maxLength === 'number') {
              entry.maxLength = maxLength
            }

            // `boolean` takes no `required` (C-103); every other field may.
            if ((field as { required?: unknown }).required === true) {
              entry.required = true
            }

            return [key, entry]
          }))
        : null,
    }])),
    texts: texts.map(text => text.key),
    textDefaults: Object.fromEntries(texts.map(text => [text.key, text.text])),
  }
}

/**
 * JSON with object keys sorted at every depth: the same spec gives the same
 * text, whatever order the declarations were read in. Arrays keep their order
 * (the order of site texts is part of the spec).
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`
  }

  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))

    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
  }

  return JSON.stringify(value)
}
