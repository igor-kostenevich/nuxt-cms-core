import { describe, expect, it } from 'vitest'
import { acceptPath, finalizeRecovery, hashToken, readName, readPassword, readToken } from '../server/cms/invitations'

const TOKEN = 'a'.repeat(43)
const invitation = { email: 'olena@example.test', expired: false, accountExists: false }

describe('invitation token (015)', () => {
  it('accepts only the base64url token the database makes', () => {
    expect(readToken(TOKEN)).toBe(TOKEN)
    expect(readToken('A-_9'.repeat(10) + 'abc')).toHaveLength(43)
    expect(readToken(`${TOKEN}=`)).toBeNull()
    expect(readToken('a'.repeat(42))).toBeNull()
    expect(readToken('a+b/'.repeat(11))).toBeNull()
    expect(readToken(123)).toBeNull()
  })

  it('hashes like the database (sha256, hex)', () => {
    // select encode(extensions.digest('cc-token', 'sha256'), 'hex')
    expect(hashToken('cc-token')).toBe('9f45f1c04abc5de2cc6160a494d352524b40bbe3b3fd6f8f5dc0fd423e717c44')
    expect(hashToken(TOKEN)).toMatch(/^[0-9a-f]{64}$/)
    expect(hashToken(TOKEN)).not.toBe(hashToken(`${TOKEN.slice(1)}b`))
  })
})

describe('name and password', () => {
  it('trims the name and refuses empty, long or control characters', () => {
    expect(readName('  Олена  ')).toBe('Олена')
    expect(readName('   ')).toBeNull()
    expect(readName('x'.repeat(81))).toBeNull()
    expect(readName('a\u0000b')).toBeNull()
    expect(readName('a\u0085b')).toBeNull() // C1: the database refuses it too
    expect(readName(null)).toBeNull()
  })

  it('wants 8 to 72 bytes', () => {
    expect(readPassword('12345678')).toBe('12345678')
    expect(readPassword('1234567')).toBeNull()
    expect(readPassword('я'.repeat(37))).toBeNull()
    expect(readPassword(undefined)).toBeNull()
  })
})

describe('acceptPath (C-134)', () => {
  const me = { id: 'u1', email: 'Olena@Example.test' }

  it('refuses an unknown or expired invitation', () => {
    expect(acceptPath(null, null, false)).toEqual({ kind: 'refuse', reason: 'invitation_invalid' })
    expect(acceptPath({ ...invitation, expired: true }, me, false)).toEqual({ kind: 'refuse', reason: 'invitation_invalid' })
  })

  it('accepts with the signed-in account only for the invitation email', () => {
    expect(acceptPath(invitation, me, true)).toEqual({ kind: 'existing', userId: 'u1' })
    expect(acceptPath(invitation, { id: 'u2', email: 'someone@example.test' }, false)).toEqual({ kind: 'refuse', reason: 'other_account' })
  })

  it('never sets the password of an existing account: sign in first', () => {
    expect(acceptPath({ ...invitation, accountExists: true }, null, false)).toEqual({ kind: 'refuse', reason: 'account_exists' })
  })

  it('creates an account only when the Auth serves only the CMS', () => {
    expect(acceptPath(invitation, null, false)).toEqual({ kind: 'new' })
    expect(acceptPath(invitation, null, true)).toEqual({ kind: 'refuse', reason: 'site_accounts' })
  })
})

describe('finalizeRecovery (C-2): an account is deleted only when it is safe', () => {
  it('keeps a membership that was committed despite the error', () => {
    expect(finalizeRecovery(undefined, 'pending')).toEqual({ kind: 'member', status: 'pending' })
    expect(finalizeRecovery('CMSIN', 'pending')).toEqual({ kind: 'member', status: 'pending' })
  })

  it('deletes only on an explicit refusal with no membership for sure', () => {
    expect(finalizeRecovery('CMSIN', null)).toEqual({ kind: 'delete', failure: 'invitation_invalid' })
    expect(finalizeRecovery('22023', null)).toEqual({ kind: 'delete', failure: 'name_required' })
  })

  it('keeps the account when the outcome is uncertain', () => {
    // A transport error or a timeout is not a rollback.
    expect(finalizeRecovery(undefined, null)).toEqual({ kind: 'keep' })
    expect(finalizeRecovery('PGRST000', null)).toEqual({ kind: 'keep' })
    expect(finalizeRecovery('57014', null)).toEqual({ kind: 'keep' })
    // The membership check itself failed: nothing is known.
    expect(finalizeRecovery('CMSIN', undefined)).toEqual({ kind: 'keep' })
  })
})
