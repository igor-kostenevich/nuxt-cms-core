import type { H3Event } from 'h3'
import { getSupabaseClient, toCmsDataError } from '../supabase'

async function getAuthClient(request?: H3Event) {
  const { getSupabaseAuthClient } = await import('../supabase-auth')
  return getSupabaseAuthClient(request)
}

function stringsOf(value: unknown): Record<string, string> {
  const values: Record<string, string> = {}

  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, text] of Object.entries(value)) {
      if (typeof text === 'string') {
        values[key] = text
      }
    }
  }

  return values
}

/**
 * Site texts (C-85, C-120). Groups of site texts are documents: the public
 * site reads what is published in one request; Edit Mode and the Texts screen
 * read the working state. Writes, Publish and Discard go through the texts of
 * documents (texts-documents.repository).
 */
export function createSiteTextsRepository(request?: H3Event, options: { bootstrapLocale?: string } = {}) {
  const bootstrapLocale = options.bootstrapLocale ?? 'en'

  /**
   * Published values of `locale` (null: the default), with the default
   * language behind them, keyed by text key. Texts from code are not included.
   */
  async function getForLocale(locale: string | null): Promise<Record<string, string>> {
    const { data, error } = await getSupabaseClient().rpc('cms_site_texts_for', {
      // PostgREST passes null through; the generated Args type has no nulls.
      page_locale: locale as string,
      bootstrap_locale: bootstrapLocale,
    })

    if (error) {
      throw toCmsDataError(error, 'Failed to load site texts')
    }

    return stringsOf(data)
  }

  /**
   * The working state of `locale` with the default language behind it, as
   * Edit Mode shows it before Publish: drafts win, a reset key is gone.
   * CMS users with pages.edit; hidden languages included.
   */
  async function getWorking(locale: string | null): Promise<Record<string, string>> {
    const { data, error } = await (await getAuthClient(request)).rpc('cms_site_texts_working', {
      page_locale: locale as string,
      bootstrap_locale: bootstrapLocale,
    })

    if (error) {
      throw toCmsDataError(error, 'Failed to load site texts')
    }

    return stringsOf(data)
  }

  return { getForLocale, getWorking }
}
