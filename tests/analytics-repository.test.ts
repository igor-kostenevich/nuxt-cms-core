import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createAnalyticsRepository } from '../app/data/repositories/analytics.repository'
import { CmsDataError } from '../app/data/errors'

// The test environment auto-imports `$fetch` from ofetch, so mock the module.
const fetchMock = vi.hoisted(() => Object.assign(vi.fn(), { create: () => fetchMock }))

vi.mock('ofetch', async (importOriginal) => {
  const original = await importOriginal<typeof import('ofetch')>()
  return { ...original, $fetch: fetchMock }
})

beforeEach(() => {
  fetchMock.mockReset()
})

async function failWith(error: unknown): Promise<CmsDataError> {
  fetchMock.mockRejectedValue(error)
  const caught = await createAnalyticsRepository().getOverview({ period: 7 }).catch((e: unknown) => e)
  expect(caught).toBeInstanceOf(CmsDataError)
  return caught as CmsDataError
}

describe('analytics repository', () => {
  it('sends the selection as the query of the overview route', async () => {
    fetchMock.mockResolvedValue({ ok: true })

    await createAnalyticsRepository().getOverview({ from: '2026-11-01', to: '2026-11-07' })

    expect(fetchMock).toHaveBeenCalledWith('/api/cms/analytics/overview', { query: { from: '2026-11-01', to: '2026-11-07' } })
  })

  it('maps 401 to auth_rejected (no valid session, 023) and 403 to permission_denied', async () => {
    expect((await failWith({ statusCode: 401 })).code).toBe('auth_rejected')
    expect((await failWith({ statusCode: 403 })).code).toBe('permission_denied')
  })

  it('maps other failures to unknown and keeps the cause', async () => {
    const cause = { statusCode: 502 }
    const error = await failWith(cause)
    expect(error.code).toBe('unknown')
    expect(error.cause).toBe(cause)
    expect((await failWith(new Error('offline'))).code).toBe('unknown')
  })
})
