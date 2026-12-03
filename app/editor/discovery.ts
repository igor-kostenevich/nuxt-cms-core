import type { CmsPageFieldRegistration } from '../data/repositories/pages.repository'
import { registryEntries, typePatterns, type EditorEngine } from './engine'

/**
 * What Edit Mode (and its discovery mode) records of the fields on screen:
 * a page by address, an entry as the patterns of its type (010c-2).
 */
export function registryFields(engine: Pick<EditorEngine, 'fields'>, entry: boolean): CmsPageFieldRegistration[] {
  const { fields } = registryEntries(engine.fields.values())
  return entry ? typePatterns(fields, engine.fields.values()) : fields
}

/**
 * Resolves once the registry has stayed still for `quietMs` (no field
 * registered, gone or changed), or after `maxMs` with false. The page is done
 * rendering its fields when its registry is still, not when it has some
 * number of them (C-123).
 */
export function registrySettled(
  engine: Pick<EditorEngine, 'registryRevision'>,
  options: { quietMs: number, maxMs: number, stepMs?: number },
): Promise<boolean> {
  const step = options.stepMs ?? 100
  const started = Date.now()

  return new Promise((resolve) => {
    let seen = engine.registryRevision.value
    let stillSince = Date.now()

    const timer = setInterval(() => {
      const now = Date.now()

      if (engine.registryRevision.value !== seen) {
        seen = engine.registryRevision.value
        stillSince = now
      }

      if (now - stillSince >= options.quietMs) {
        clearInterval(timer)
        resolve(true)
      } else if (now - started >= options.maxMs) {
        clearInterval(timer)
        resolve(false)
      }
    }, step)
  })
}
