import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { resolveCmsContent } from '../src/content'
import { buildCmsSchemaSpec, canonicalJson } from '../src/schema'
import { resolveCmsTexts } from '../src/texts'

const content = resolveCmsContent({
  types: {
    post: { label: 'Posts', route: '/blog/[slug]' },
    vacancy: {
      label: 'Vacancies',
      fields: {
        title: { type: 'text', label: 'Title', required: true, maxLength: 120 },
        summary: { type: 'textarea', label: 'Summary', maxLength: 280 },
        remote: { type: 'boolean', label: 'Remote' },
        apply: { type: 'link', label: 'Apply' },
      },
    },
  },
}).content

const texts = resolveCmsTexts({ 'nav.home': 'Home', 'footer.copyright': '©', 'nav.about': 'About' }).texts

describe('schema spec (010c-1, C-121)', () => {
  it('keeps what the database needs: field types, maxLength, required, texts from code; route types have no fields', () => {
    expect(buildCmsSchemaSpec(content.types, texts)).toEqual({
      types: {
        post: { route: true, fields: null },
        vacancy: {
          route: false,
          fields: {
            title: { type: 'text', maxLength: 120, required: true },
            summary: { type: 'textarea', maxLength: 280 },
            remote: { type: 'boolean' },
            apply: { type: 'link' },
          },
        },
      },
      texts: ['nav.home', 'footer.copyright', 'nav.about'],
      // 010c-3: the texts from code, for search and counters; never content.
      textDefaults: { 'nav.home': 'Home', 'footer.copyright': '©', 'nav.about': 'About' },
    })
  })

  it('hashes the same declarations the same, whatever the key order', () => {
    const a = canonicalJson({ b: 1, a: { d: [1, 2], c: null } })
    const b = canonicalJson({ a: { c: null, d: [1, 2] }, b: 1 })

    expect(a).toBe(b)
    expect(a).toBe('{"a":{"c":null,"d":[1,2]},"b":1}')
  })

  it('a new key or a changed field changes the hash; the order of site texts counts', () => {
    const hash = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex')
    const spec = buildCmsSchemaSpec(content.types, texts)

    expect(hash(spec)).toBe(hash(buildCmsSchemaSpec(content.types, texts)))
    expect(hash(spec)).not.toBe(hash({ ...spec, texts: [...spec.texts, 'nav.new'] }))
    expect(hash(spec)).not.toBe(hash({ ...spec, texts: [...spec.texts].reverse() }))
  })
})
