import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createLatest, invitationUrl, isLastOwner, sortTeam } from '../app/admin/useAdminUsers'
import { CmsDataError } from '../app/data/errors'
import { createUsersRepository, toTeamRow } from '../app/data/repositories/users.repository'
import type { CmsTeamRow } from '../app/types/users'

let response: { data: unknown, error: unknown } = { data: null, error: null }
const calls: { name: string, args: unknown }[] = []

vi.mock('../app/data/supabase-auth', () => ({
  getSupabaseAuthClient: () => ({
    rpc: (name: string, args: unknown) => {
      calls.push({ name, args })
      return Promise.resolve(response)
    },
  }),
}))

beforeEach(() => {
  calls.length = 0
  response = { data: null, error: null }
})

function row(overrides: Partial<CmsTeamRow>): CmsTeamRow {
  return {
    kind: 'member',
    id: 'u1',
    email: 'a@example.test',
    displayName: null,
    role: 'editor',
    status: 'active',
    isSelf: false,
    expiresAt: null,
    createdAt: '2026-12-12T10:00:00Z',
    lastSignInAt: null,
    ...overrides,
  }
}

describe('users repository (015)', () => {
  it('maps the team rows and refuses an unknown status or role', () => {
    expect(toTeamRow({
      kind: 'invitation', id: 'i1', email: 'b@example.test', display_name: null, role: 'admin', status: 'expired',
      is_self: false, expires_at: '2026-12-19T10:00:00Z', created_at: '2026-12-12T10:00:00Z', last_sign_in_at: null,
    })).toMatchObject({ kind: 'invitation', role: 'admin', status: 'expired', expiresAt: '2026-12-19T10:00:00Z' })

    expect(() => toTeamRow({
      kind: 'member', id: 'u1', email: 'a', display_name: null, role: 'boss', status: 'active',
      is_self: false, expires_at: null, created_at: '', last_sign_in_at: null,
    })).toThrow(CmsDataError)
  })

  it('passes the approval result through and rejects anything else', async () => {
    response = { data: 'code_changed', error: null }
    await expect(createUsersRepository().approve('u1', 'editor', '123456')).resolves.toBe('code_changed')
    expect(calls[0]).toEqual({ name: 'cms_user_approve', args: { target: 'u1', approve_role: 'editor', code: '123456' } })

    response = { data: 'maybe', error: null }
    await expect(createUsersRepository().approve('u1', 'editor', '123456')).rejects.toBeInstanceOf(CmsDataError)
  })

  it.each([
    ['CMSLO', 'last_owner'],
    ['CMSSE', 'self'],
    ['CMSAM', 'already_member'],
    ['CMSRL', 'rate_limited'],
    ['CMSST', 'wrong_state'],
    ['42501', 'permission_denied'],
  ])('maps %s to %s', async (code, expected) => {
    response = { data: null, error: { code, message: 'refused', details: '', hint: '' } }
    const error = await createUsersRepository().setRole('u1', 'admin').catch((cause: unknown) => cause)
    expect((error as CmsDataError).code).toBe(expected)
  })

  it('returns the own access, the code only as the database gives it', async () => {
    response = { data: [{ status: 'pending', role: 'editor', display_name: 'Olena', approval_code: '048213' }], error: null }
    await expect(createUsersRepository().myAccess()).resolves.toEqual({
      status: 'pending', role: 'editor', displayName: 'Olena', approvalCode: '048213',
    })

    response = { data: [], error: null }
    await expect(createUsersRepository().myAccess()).resolves.toBeNull()
  })
})

describe('team screen helpers (015)', () => {
  it('puts waiting members first, then the team, then invitations', () => {
    const sorted = sortTeam([
      row({ kind: 'invitation', id: 'i1', email: 'c@example.test', status: 'invited' }),
      row({ id: 'u2', email: 'b@example.test' }),
      row({ id: 'u3', email: 'z@example.test', status: 'pending' }),
    ])
    expect(sorted.map(item => item.id)).toEqual(['u3', 'u2', 'i1'])
  })

  it('keeps the token in the fragment of the link', () => {
    expect(invitationUrl('https://site.example', 'tok')).toBe('https://site.example/admin/invite#t=tok')
  })

  it('knows the only active owner', () => {
    const owner = row({ id: 'o1', role: 'owner' })
    const second = row({ id: 'o2', role: 'owner', status: 'disabled' })
    expect(isLastOwner(owner, [owner, second])).toBe(true)
    expect(isLastOwner(owner, [owner, { ...second, status: 'active' }])).toBe(false)
    expect(isLastOwner(row({}), [row({})])).toBe(false)
  })
})

describe('createLatest (C-4)', () => {
  it('drops an older read that arrives after a new code', () => {
    const latest = createLatest()
    const read = latest.take() // the 20 s poll starts reading the old code
    const renew = latest.take() // the person asks for a new code
    expect(latest.isLatest(renew)).toBe(true) // the new code is applied
    expect(latest.isLatest(read)).toBe(false) // the late poll answer is dropped
  })

  it('knows whether anything was asked yet', () => {
    const latest = createLatest()
    expect(latest.started()).toBe(false)
    latest.take()
    expect(latest.started()).toBe(true)
  })
})
