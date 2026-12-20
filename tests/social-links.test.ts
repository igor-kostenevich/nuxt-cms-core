import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { isSocialUrl, normalizeSocialUrl, socialUrlSource } from '../app/admin/social-links'
import { CMS_SOCIAL_NETWORKS, type CmsSocialNetwork } from '../app/types/settings'
import fixture from './fixtures/social-links.json'

const MIGRATION = readFileSync(new URL('../supabase/migrations/20261227100000_cms_site_settings_page.sql', import.meta.url), 'utf8')

/** The CHECK pattern of a network as the migration spells it. */
function sqlSource(network: CmsSocialNetwork): string {
  const match = MIGRATION.match(new RegExp(`${network}_url ~ '([^']+)'`))
  expect(match, `pattern of ${network} in the migration`).not.toBeNull()
  return match![1]!
}

const cases = fixture.cases as { network: CmsSocialNetwork, typed: string, url: string | null, problem?: string }[]

describe('social links (024)', () => {
  it.each(CMS_SOCIAL_NETWORKS)('uses the same pattern as the database for %s', (network) => {
    expect(socialUrlSource(network)).toBe(sqlSource(network))
  })

  it.each(cases.map(item => [item.network, item.typed, item] as const))('normalizes %s «%s»', (_network, _typed, item) => {
    const result = normalizeSocialUrl(item.network, item.typed)

    if (item.url === null) {
      expect(result).toEqual({ ok: false, problem: item.problem })
    } else {
      expect(result).toEqual({ ok: true, url: item.url })
    }
  })

  it('keeps every normalized link within what the database accepts, and nothing the normalizer refuses gets in as typed', () => {
    for (const item of cases) {
      const sql = new RegExp(sqlSource(item.network))

      if (item.url !== null) {
        expect(sql.test(item.url) && item.url.length <= 500, item.url).toBe(true)
        expect(isSocialUrl(item.network, item.url)).toBe(true)
      } else {
        expect(sql.test(item.typed) && item.typed.length <= 500, item.typed).toBe(false)
      }
    }
  })

  it('accepts a link only on its own network', () => {
    expect(isSocialUrl('instagram', 'https://t.me/ranok')).toBe(false)
    expect(isSocialUrl('telegram', 'https://t.me/ranok')).toBe(true)
  })
})
