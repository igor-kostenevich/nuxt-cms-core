import { cmsConfig } from '#cms/config'
import { cmsContent } from '#cms/content'
import { onMounted, shallowRef, watch, type Ref } from 'vue'
import { createAnalyticsRepository, type CmsAnalyticsSelection } from '../data/repositories/analytics.repository'
import { createPagesRepository } from '../data/repositories/pages.repository'
import { createLatestLoader } from './analytics-loader'
import type { CmsAnalyticsOverview } from '../types/analytics'
import type { CmsContentLabel } from '../../src/content'

/**
 * The Analytics screen (013). Browser only: the report can take a second at
 * Google, so the page renders at once and loads after mount. Switching the
 * period fast is safe: only the answer to the latest request is kept. A new
 * request goes out only when the selection itself changes (from the URL).
 */
export function useAdminAnalytics(selection: Ref<CmsAnalyticsSelection>, enabled: Ref<boolean>) {
  const repository = createAnalyticsRepository()
  const overview = shallowRef<CmsAnalyticsOverview | null>(null)
  const pending = shallowRef(true)
  const error = shallowRef<unknown>(null)
  const loader = createLatestLoader(repository.getOverview, {
    start: () => {
      pending.value = true
      error.value = null
    },
    done: (value) => {
      overview.value = value
      pending.value = false
    },
    fail: (cause) => {
      error.value = cause
      pending.value = false
    },
  })

  function load() {
    if (!enabled.value) {
      pending.value = false
      return
    }

    void loader.load(selection.value)
  }

  onMounted(load)
  // By value: a recomputed but equal selection is not a new request.
  watch(() => JSON.stringify(selection.value), load)

  return { overview, pending, error, reload: load }
}

/**
 * Site path → CMS page for Top pages: declared pages of cms.content.ts by
 * their path, other known pages by where they were opened. Exact match only:
 * language versions are not merged (013).
 */
export async function loadPageNames(): Promise<Map<string, { label: CmsContentLabel | null, key: string }>> {
  const names = new Map<string, { label: CmsContentLabel | null, key: string }>()

  for (const page of cmsContent.pages) {
    if (page.path) {
      names.set(page.path, { label: page.label, key: page.key })
    }
  }

  try {
    const known = await createPagesRepository(undefined, { bootstrapLocale: cmsConfig.defaultLocale }).listForAdmin()

    for (const row of known) {
      if (row.editPath && !names.has(row.editPath)) {
        names.set(row.editPath, { label: null, key: row.key })
      }
    }
  }
  catch {
    // Names are a convenience: paths are shown without them.
  }

  return names
}
