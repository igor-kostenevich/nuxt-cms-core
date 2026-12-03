<script setup lang="ts">
import { onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import { until } from '@vueuse/core'
import { cmsConfig } from '#cms/config'
import { cmsSchema } from '#cms/schema'
import { createDocumentRepository } from './document-repository'
import { createEditorEngine } from './engine'
import { createEditorView } from './view'
import { bindEntryTo, bindPageTo, type OpenedEntry } from './bindings'
import { CMS_EDITOR_UI, CMS_SITE_TEXTS_SOURCE, type CmsEditorContext } from './context'
import { registryFields, registrySettled } from './discovery'
import { createSiteTextsRepository } from '../data/repositories/site-texts.repository'
import { createFieldDiscoveryRepository } from '../data/repositories/field-discovery.repository'
import { useCmsLocaleState } from '../primitives/locale'
import { DISCOVERY_MESSAGE, type DiscoveryMessage, type DiscoveryOutcome } from '../admin/discovery-protocol'

/**
 * Field discovery (010c-2, MASTER_PLAN C-123): the Client page rendered in a
 * hidden iframe of the admin, only so its primitives register their fields
 * with an Engine, the same way as in Edit Mode. Read only: no Content Lock, no
 * toolbar or Overlay, no save, no draft, no revision, no Activity. What the
 * Engine registered is saved with the lease of the scan (the admin claimed it)
 * and the admin is told by a message.
 *
 * Done when the page has rendered (its Suspense resolved: async setup and
 * awaited data), the Engine is ready, the registry has been still for a
 * second, and the server confirmed the save. A registry that never settles is
 * a `timeout`, not a save: a scan that did not finish never marks the registry
 * current. The edited locale is the default one: the registry records the
 * original.
 */

const props = defineProps<{
  path: string
  entry?: OpenedEntry | null
  scanId: string
  token: string
}>()

/** The registry is done when still this long. */
const QUIET_MS = 1000
/** Longest wait for the page to render and the Engine to load; the admin gives up later (20 s). */
const LOAD_MS = 12_000
/** Longest wait for the registry to settle. */
const SETTLE_MS = 6000

const documents = createDocumentRepository({ bootstrapLocale: cmsConfig.defaultLocale })
const engine = createEditorEngine({
  repository: documents.repository,
  locale: null,
  historyLimit: 1,
  discover: true,
})
const view = createEditorView(engine)
const discovery = createFieldDiscoveryRepository()

const context: CmsEditorContext = {
  engine,
  view,
  bindPage: key => bindPageTo(engine, key, props.entry),
  bindEntry: type => bindEntryTo(engine, documents, type, props.entry),
  discovering: true,
}

provide(CMS_EDITOR_UI, context)

// Header and footer show the working state of site texts, as in Edit Mode.
const siteTexts = createSiteTextsRepository(undefined, { bootstrapLocale: cmsConfig.defaultLocale })
provide(CMS_SITE_TEXTS_SOURCE, { load: locale => siteTexts.getWorking(locale) })

/** The page under the layout has rendered (Suspense `resolve`). */
const pageReady = ref(false)

const cmsLocale = useCmsLocaleState()
const localeBefore = cmsLocale.value

watch(engine.locale, (next) => {
  cmsLocale.value = next
}, { immediate: true })

onBeforeUnmount(() => {
  cmsLocale.value = localeBefore
  document.documentElement.removeAttribute('data-cms-discovering')
})

/** Resolves with whether `condition` became true within `ms`. */
async function within(condition: () => boolean, ms: number): Promise<boolean> {
  await Promise.race([
    until(condition).toBe(true),
    new Promise(resolve => setTimeout(resolve, ms)),
  ])
  return condition()
}

async function discover(): Promise<DiscoveryOutcome> {
  const failed = () => engine.status.value === 'error'
  // One budget for rendering and loading, so the frame reports before the
  // admin gives up on it (20 s).
  const deadline = Date.now() + LOAD_MS
  const left = () => Math.max(0, deadline - Date.now())

  if (!await within(() => pageReady.value || failed(), left())) {
    return { status: 'failed', reason: 'timeout' }
  }

  // The page binds the Engine in its setup (useCmsPage / useCmsEntry); a
  // child rendered a little later gets a moment. A page that never binds it
  // has no CMS content.
  if (!failed() && !await within(() => engine.entity.value !== null || failed(), QUIET_MS)) {
    return { status: 'failed', reason: 'unbound' }
  }

  if (!await within(() => engine.status.value === 'ready' || failed(), left())) {
    return { status: 'failed', reason: 'timeout' }
  }

  if (failed()) {
    return { status: 'failed', reason: 'load' }
  }

  // Still changing after the longest wait (a field that keeps re-registering):
  // what is on screen now is not known to be the whole page.
  if (!await registrySettled(engine, { quietMs: QUIET_MS, maxMs: SETTLE_MS })) {
    return { status: 'failed', reason: 'timeout' }
  }

  const bound = engine.entity.value

  if (!bound) {
    return { status: 'failed', reason: 'unbound' }
  }

  const entry = props.entry ?? null
  const target = entry ? { type: entry.type } : { page: bound.key }

  try {
    const status = await discovery.save(
      target,
      props.token,
      { id: cmsSchema.buildId, builtAt: cmsSchema.builtAt },
      entry ? null : props.path,
      registryFields(engine, Boolean(entry)),
    )
    return { status }
  } catch {
    return { status: 'failed', reason: 'save' }
  }
}

onMounted(async () => {
  document.documentElement.setAttribute('data-cms-discovering', '')
  const outcome = await discover()
  const message: DiscoveryMessage = { type: DISCOVERY_MESSAGE, scanId: props.scanId, outcome }

  // Only to a page of this origin: the admin that opened the frame.
  window.parent.postMessage(message, window.location.origin)
})
</script>

<template>
  <div
    class="cms-discovery"
    aria-hidden="true"
  >
    <Suspense @resolve="pageReady = true">
      <slot />
    </Suspense>
  </div>
</template>
