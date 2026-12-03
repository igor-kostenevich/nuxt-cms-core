import { computed, ref } from 'vue'
import { cmsContent } from '#cms/content'
import { cmsSchema } from '#cms/schema'
import {
  createFieldDiscoveryRepository,
  type CmsDiscoveryState,
  type CmsFieldsTarget,
} from '../data/repositories/field-discovery.repository'
import { routePrefix } from '../editor/entry-route'
import {
  createDiscoveryQueue,
  runInFrame,
  whenIdle,
  type DiscoveryResult,
  type DiscoveryTask,
} from './discovery'

/** A frame gives up after this long; then up to two more tries (C-123). */
const TIMEOUT_MS = 20_000
const RETRIES = 2

// One queue per tab: whichever screen asks, one frame at a time.
let queue: ReturnType<typeof createDiscoveryQueue> | null = null
const tick = ref(0)

function sharedQueue() {
  if (!queue) {
    const repository = createFieldDiscoveryRepository()

    queue = createDiscoveryQueue({
      claim: (target, options) => repository.claim(target, { id: cmsSchema.buildId, builtAt: cmsSchema.builtAt }, options),
      fail: (target, token, reason) => repository.fail(target, token, reason),
      run: (url, scanId, timeoutMs) => runInFrame(url, scanId, timeoutMs),
      idle: whenIdle,
      scanId: () => crypto.randomUUID(),
    }, { retries: RETRIES, timeoutMs: TIMEOUT_MS }, () => {
      tick.value++
    })
  }

  return queue
}

/** Declared static pages, by key. */
function pageTask(key: string, force: boolean): DiscoveryTask | null {
  const page = cmsContent.pages.find(item => item.key === key)
  return page ? { target: { page: key }, path: page.path, force } : null
}

/** A type with a route, scanned on one of its entries. */
function typeTask(key: string, force: boolean): DiscoveryTask | null {
  const type = cmsContent.types.find(item => item.key === key)
  return type?.route ? { target: { type: key }, path: routePrefix(type.route), force } : null
}

/**
 * Field discovery for admin screens (010c-2, C-123). Browser only.
 *
 *   - `scanStale`: declared pages that are new, stale or failed, in the
 *     background (the Texts screen on open);
 *   - `scanPage`: "Refresh fields", even when current;
 *   - `scanType`: a type with a route, on one of its entries, when its
 *     registry is missing or from another build (opening the type, export);
 *   - `ensure`: what export waits for; it gets each target's result, so it
 *     can list failures instead of exporting silently without them.
 */
export function useAdminDiscovery() {
  const repository = createFieldDiscoveryRepository()

  const progress = computed(() => {
    void tick.value
    return queue?.progress() ?? { running: false, total: 0, done: 0 }
  })
  const failures = computed(() => {
    void tick.value
    return queue?.failures() ?? []
  })
  /** The admin is older than the synced deployment: reload it (scans write nothing). */
  const staleBuild = computed(() => {
    void tick.value
    return queue?.staleBuild() ?? false
  })

  function state(): Promise<CmsDiscoveryState[]> {
    return repository.state(cmsSchema.buildId)
  }

  function run(tasks: (DiscoveryTask | null)[]): Promise<DiscoveryResult[]> {
    const chosen = tasks.filter((task): task is DiscoveryTask => task !== null)
    return chosen.length > 0 ? sharedQueue().add(chosen) : Promise.resolve([])
  }

  /** Declared pages whose registry is not current for this build and content. */
  async function scanStale(): Promise<DiscoveryResult[]> {
    const known = new Map((await state())
      .filter(item => 'page' in item.target)
      .map(item => [(item.target as { page: string }).page, item.status]))

    return run(cmsContent.pages
      .filter(page => known.get(page.key) !== 'fresh' && known.get(page.key) !== 'scanning')
      .map(page => pageTask(page.key, false)))
  }

  function scanPage(key: string): Promise<DiscoveryResult[]> {
    return run([pageTask(key, true)])
  }

  /** Scans a type unless its registry is current for this build (the server decides). */
  function scanType(key: string, options: { force?: boolean } = {}): Promise<DiscoveryResult[]> {
    return run([typeTask(key, Boolean(options.force))])
  }

  /** For export: scans the targets that are not current and reports each one. */
  function ensure(targets: CmsFieldsTarget[]): Promise<DiscoveryResult[]> {
    return run(targets.map(target => ('page' in target ? pageTask(target.page, false) : typeTask(target.type, false))))
  }

  /** Removes unconfirmed fields of a page from the registry (content stays). */
  function prune(page: string): Promise<number> {
    return repository.prune(page)
  }

  return { progress, failures, staleBuild, state, scanStale, scanPage, scanType, ensure, prune }
}
