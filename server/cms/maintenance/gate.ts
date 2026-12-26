import type { H3Event } from 'h3'
import { createSettingsRepository } from '../../../app/data/repositories/settings.repository'
import { createMaintenanceFlag } from './flag'

/**
 * The flag of this server process (025): one cache for all requests, read
 * anonymously (server/cms/maintenance/flag.ts for the timings).
 */
const flag = createMaintenanceFlag({
  read: signal => createSettingsRepository().getMaintenanceMode(signal),
  warn: message => console.warn(`[nuxt-cms-core] maintenance: ${message}`),
})

/** True while the site is closed for visitors. Never rejects. */
export function readMaintenanceFlag(): Promise<boolean> {
  return flag.get()
}

/** What the gate leaves for the Nuxt app of a member's request (app/middleware/cms-maintenance.global.ts). */
export interface CmsMaintenanceContext {
  active: true
}

export const MAINTENANCE_CONTEXT_KEY = 'cmsMaintenance'

/** Set on a request the gate let through (a pass or an active member). */
export const MAINTENANCE_PASSED_KEY = 'cmsMaintenancePassed'

/**
 * The context of the request this one was made for, when the server called
 * itself with `event.$fetch` / `event.fetch` (h3 passes it as `__unenv__`).
 * A visitor's request on a preset that answers through `localCall` (Netlify)
 * has `__unenv__` too, without that request's context.
 */
export function requestContextOf(event: H3Event): Record<string, unknown> | undefined {
  const value = (event.node.req as { __unenv__?: unknown }).__unenv__
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : undefined
}

/** Whole seconds a visitor or a crawler is asked to wait before trying again. */
export const MAINTENANCE_RETRY_AFTER = 3600

/** Logs at most once a minute, so an outage shows in the log without filling it. */
export function throttledWarn(): (message: string) => void {
  let at = -Infinity

  return (message) => {
    const now = Date.now()

    if (now - at >= 60_000) {
      at = now
      console.warn(`[nuxt-cms-core] maintenance: ${message}`)
    }
  }
}
