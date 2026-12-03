import { describe, expect, it, vi } from 'vitest'
import { createTextsRepository } from '../app/data/repositories/texts.repository'

vi.mock('#imports', () => ({ useRuntimeConfig: vi.fn() }))

let tables: Record<string, { data: unknown, error: unknown }> = {}
const queries: { table: string, calls: [string, unknown[]][] }[] = []

// `from(table)` starts a chain that resolves at `.returns()` with the table's response.
const client = {
  from(table: string) {
    const query = { table, calls: [] as [string, unknown[]][] }
    queries.push(query)
    const builder: Record<string, (...args: unknown[]) => unknown> = new Proxy({}, {
      get: (_target, method: string) => method === 'then'
        ? undefined
        : (...args: unknown[]) => {
            query.calls.push([method, args])
            return method === 'returns' ? Promise.resolve(tables[table]) : builder
          },
    })
    return builder
  },
}

vi.mock('../app/data/supabase-auth', () => ({ getSupabaseAuthClient: () => client }))

describe('TextsRepository.listPages', () => {
  it('reads fields through the document (014), pages without fields too (010c-2)', async () => {
    queries.length = 0
    tables = {
      cms_pages: {
        data: [
          {
            key: 'home',
            edit_path: '/',
            document: {
              fields: [
                { address: 'b', kind: 'text', label: null, default_text: null, section: null, position: 1, tag: null, item: null },
                { address: 'a', kind: 'text', label: 'Title', default_text: 'Hi', section: 'Hero', position: 0, tag: 'h1', item: null },
              ],
            },
          },
          { key: 'empty', edit_path: null, document: { fields: [] } },
        ],
        error: null,
      },
    }

    const pages = await createTextsRepository().listPages()

    expect(pages).toEqual([{
      key: 'home',
      editPath: '/',
      fields: [
        { address: 'a', kind: 'text', label: 'Title', defaultText: 'Hi', section: 'Hero', position: 0, tag: 'h1', item: null },
        { address: 'b', kind: 'text', label: null, defaultText: null, section: null, position: 1, tag: null, item: null },
      ],
    }, { key: 'empty', editPath: null, fields: [] }])
    expect(queries[0]!.calls.find(([method]) => method === 'select')?.[1][0])
      .toContain('document:cms_documents!inner(fields:cms_page_fields(')
  })
})
