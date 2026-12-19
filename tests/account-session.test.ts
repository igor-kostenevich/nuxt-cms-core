import { fileURLToPath } from 'node:url'
import { AuthApiError, AuthRetryableFetchError, AuthWeakPasswordError } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { itemPreview, itemPublished } from './fixtures/item-publication'
import {
  editorsHaveUnsavedWork,
  editorsPaused,
  loginAfter,
  registerEditorGuard,
  resumeEditors,
  sessionEndAction,
  suspendEditors,
} from '../app/admin/session-end'
import { isPasswordRecoveryOn, readRecoveryLink, withoutRecoveryParams } from '../app/admin/recovery'
import { readDisplayName } from '../app/auth/display-name'
import { CmsDataError } from '../app/data/errors'
import { expectSessionUser, tokenFitsTab } from '../app/data/session-guard'
import { passwordFailure, refuseForeignToken } from '../app/data/supabase-auth'
import { createEditorEngine, type EditorRepository } from '../app/editor/engine'
import { pausable } from '../app/editor/pausable'

// The adapter and the recovery helpers read runtime config through #imports.
vi.mock('#imports', () => ({ useRuntimeConfig: () => ({ public: { cms: {} } }) }))

describe('sessionEndAction (023, the coordinator table)', () => {
  const tab = 'user-a'
  const cases: [string, Parameters<typeof sessionEndAction>[0], ReturnType<typeof sessionEndAction>][] = [
    ['same user: nothing (a repeated SIGNED_IN does not reload)', { tabUserId: tab, sessionUserId: tab, signedOutHere: false, unsavedWork: true }, 'none'],
    ['no tab user: nothing', { tabUserId: null, sessionUserId: null, signedOutHere: false, unsavedWork: false }, 'none'],
    ['signed out here', { tabUserId: tab, sessionUserId: null, signedOutHere: true, unsavedWork: false }, 'signed_out'],
    ['session gone, no work', { tabUserId: tab, sessionUserId: null, signedOutHere: false, unsavedWork: false }, 'session_ended'],
    ['session gone, unsaved work', { tabUserId: tab, sessionUserId: null, signedOutHere: false, unsavedWork: true }, 'relogin_ended'],
    ['another user, no work', { tabUserId: tab, sessionUserId: 'user-b', signedOutHere: false, unsavedWork: false }, 'reload'],
    ['another user, unsaved work', { tabUserId: tab, sessionUserId: 'user-b', signedOutHere: false, unsavedWork: true }, 'relogin_other'],
  ]

  it.each(cases)('%s', (_name, input, expected) => {
    expect(sessionEndAction(input)).toBe(expected)
  })

  it('comes back to the page only after a session ended, not after «Sign out»', () => {
    expect(loginAfter('session_ended', '/admin/edit/uk/blog/post?entry=1')).toEqual({
      path: '/admin/login',
      query: { reason: 'session_ended', redirect: '/admin/edit/uk/blog/post?entry=1' },
    })
    expect(loginAfter('signed_out', '/admin/users')).toEqual({ path: '/admin/login', query: { reason: 'signed_out' } })
    expect(loginAfter('session_ended', null)).toEqual({ path: '/admin/login', query: { reason: 'session_ended' } })
  })
})

describe('editor guards', () => {
  it('pauses and resumes every registered editor; a late one starts paused', () => {
    const first = { hasUnsavedWork: () => true, suspend: vi.fn(), resume: vi.fn(), discard: vi.fn() }
    const stop = registerEditorGuard(first)

    expect(editorsHaveUnsavedWork()).toBe(true)
    suspendEditors()
    expect(first.suspend).toHaveBeenCalledOnce()
    expect(editorsPaused()).toBe(true)

    const late = { hasUnsavedWork: () => false, suspend: vi.fn(), resume: vi.fn(), discard: vi.fn() }
    const stopLate = registerEditorGuard(late)
    expect(late.suspend).toHaveBeenCalledOnce()

    resumeEditors()
    expect(first.resume).toHaveBeenCalledOnce()
    expect(late.resume).toHaveBeenCalledOnce()
    expect(editorsPaused()).toBe(false)

    stop()
    stopLate()
    expect(editorsHaveUnsavedWork()).toBe(false)
  })
})

function repository(overrides: Partial<EditorRepository> = {}): EditorRepository {
  return {
    getEditable: vi.fn(async (key: string, locale: string | null) => ({
      key,
      locale: locale ?? 'uk',
      defaultLocale: 'uk',
      base: null,
      draft: null,
      draftUpdatedAt: null,
      published: { hero: { title: 'Live' } },
      publishedAt: '2026-12-18T10:00:00Z',
      media: {},
    })),
    getLocaleStates: vi.fn(async () => []),
    registerFields: vi.fn(async () => undefined),
    saveDraft: vi.fn(async () => '2026-12-18T11:00:00Z'),
    preview: vi.fn(async () => itemPreview()),
    publish: vi.fn(async () => itemPublished()),
    restore: vi.fn(async () => undefined),
    listVersions: vi.fn(async () => ({ versions: [], total: 0 })),
    versionOf: vi.fn(async () => null),
    acquireLock: vi.fn(async () => 'token-1'),
    heartbeatLock: vi.fn(async () => undefined),
    releaseLock: vi.fn(async () => undefined),
    forceUnlock: vi.fn(async () => undefined),
    getLockStatus: vi.fn(async () => null),
    prepareUnloadRelease: vi.fn(async () => undefined),
    releaseLockOnUnload: vi.fn(),
    ...overrides,
  }
}

async function pausedEngine(base = repository()) {
  const engine = createEditorEngine({
    repository: pausable(base, () => engine.suspended.value),
    locale: 'uk',
    historyLimit: 3,
  })
  await engine.load('home')
  return { engine, base }
}

describe('a paused editor (023)', () => {
  it('sends nothing while paused and keeps the local changes', async () => {
    const { engine, base } = await pausedEngine()
    engine.set('hero.title', 'Unsaved')
    engine.suspend()

    await expect(engine.save()).resolves.toBe(false)
    await engine.heartbeat()
    await engine.takeOver()
    await engine.reload()
    await engine.refreshLockStatus()
    await expect(engine.previewPublish()).resolves.toBeNull()

    expect(base.saveDraft).not.toHaveBeenCalled()
    expect(base.heartbeatLock).not.toHaveBeenCalled()
    expect(base.preview).not.toHaveBeenCalled()
    expect(base.getEditable).toHaveBeenCalledTimes(1)
    expect(engine.saveStatus.value).toBe('idle')
    expect(engine.get('hero.title')).toBe('Unsaved')
    expect(engine.dirty.value).toBe(true)

    // The release on tab close still goes: unload-release.ts refuses any token but the tab user's.
    engine.releaseOnUnload()
    expect(base.releaseLockOnUnload).toHaveBeenCalledOnce()

    engine.resume()
    await expect(engine.save()).resolves.toBe(true)
    expect(base.saveDraft).toHaveBeenCalledOnce()
  })

  it('applies a save sent before the pause without overwriting newer local changes', async () => {
    let finish: (value: string) => void = () => undefined
    const { engine } = await pausedEngine(repository({
      saveDraft: vi.fn(() => new Promise<string>((resolve) => {
        finish = resolve
      })),
    }))

    engine.set('hero.title', 'Sent')
    const saving = engine.save()
    await Promise.resolve()
    engine.suspend()
    engine.set('hero.title', 'Typed after')
    finish('2026-12-18T11:00:00Z')

    await expect(saving).resolves.toBe(true)
    expect(engine.get('hero.title')).toBe('Typed after')
    expect(engine.dirty.value).toBe(true)
  })

  it('refuses the next step of an operation started before the pause (save → publish)', async () => {
    const base = repository()
    const { engine } = await pausedEngine(base)
    engine.set('hero.title', 'New')
    const preview = itemPreview()
    // The pause comes while the draft is being saved, inside the auth callback.
    vi.mocked(base.saveDraft).mockImplementationOnce(async () => {
      engine.suspend()
      return '2026-12-18T11:00:00Z'
    })

    await expect(engine.publish(preview)).resolves.toBe(false)
    expect(base.publish).not.toHaveBeenCalled()
  })

  it('refuses a call through the wrapper with auth_rejected', async () => {
    const wrapped = pausable(repository(), () => true)
    await expect(wrapped.heartbeatLock('home', 't')).rejects.toSatisfy(error => error instanceof CmsDataError && error.code === 'auth_rejected')
  })
})

describe('passwordFailure (GoTrue v2.195 codes, 023 S-1)', () => {
  const api = (code: string, status = 400) => new AuthApiError('server text', status, code)

  it.each([
    [api('current_password_invalid'), 'wrong_current'],
    [api('current_password_required'), 'wrong_current'],
    [api('invalid_credentials'), 'wrong_current'],
    [api('same_password', 422), 'same_password'],
    [new AuthWeakPasswordError('weak', 422, ['length']), 'weak_password'],
    [api('reauthentication_needed'), 'reauthentication_needed'],
    [api('over_request_rate_limit', 429), 'rate_limited'],
    [api('something_new', 429), 'rate_limited'],
    [api('cms_session_changed', 403), 'account_changed'],
    [new AuthRetryableFetchError('offline', 0), 'failure'],
    [new Error('boom'), 'failure'],
    [null, 'failure'],
  ] as const)('%#: %s', (error, expected) => {
    expect(passwordFailure(error)).toBe(expected)
  })
})

describe('password recovery helpers (023, C-138)', () => {
  it('is on only for true or "true"', () => {
    expect(isPasswordRecoveryOn(true)).toBe(true)
    expect(isPasswordRecoveryOn('true')).toBe(true)

    for (const value of [undefined, null, false, 'false', '', 'TRUE', '1', 1, 'yes']) {
      expect(isPasswordRecoveryOn(value), String(value)).toBe(false)
    }
  })

  it('reads the code and an error from the query or the fragment', () => {
    expect(readRecoveryLink('?code=abc', '')).toEqual({ code: true, error: null })
    expect(readRecoveryLink('', '')).toEqual({ code: false, error: null })
    expect(readRecoveryLink(
      '?error=access_denied&error_code=otp_expired&error_description=x',
      '#error=access_denied&error_code=otp_expired&sb=',
    )).toEqual({ code: false, error: 'otp_expired' })
    expect(readRecoveryLink('', '#error=access_denied')).toEqual({ code: false, error: 'access_denied' })
  })

  it('removes only the link parameters from the address', () => {
    expect(withoutRecoveryParams('/admin/recovery', '?code=abc')).toBe('/admin/recovery')
    expect(withoutRecoveryParams('/admin/recovery', '?error=a&error_code=b&error_description=c&lang=uk')).toBe('/admin/recovery?lang=uk')
  })
})

describe('readDisplayName: the rule of the page, the server and cms_users_display_name', () => {
  it.each([
    ['  Olena Kovalenko  ', 'Olena Kovalenko'],
    ['я'.repeat(80), 'я'.repeat(80)],
    ['🌿'.repeat(80), '🌿'.repeat(80)],
    ['Олена 🌿', 'Олена 🌿'],
    ['\tLead', 'Lead'],
    ['\u00A0Bob\u00A0', 'Bob'],
    ['👨\u200D👩\u200D👧', '👨\u200D👩\u200D👧'],
    ['می\u200Cخواهم', 'می\u200Cخواهم'],
    ['محمد علي', 'محمد علي'],
    ['Dana \u05D3\u05E0\u05D4', 'Dana \u05D3\u05E0\u05D4'],
    ['Ann \u2764\uFE0F', 'Ann \u2764\uFE0F'],
    ['🇺🇦 Олег', '🇺🇦 Олег'],
    // 023 X-7: modifiers may end a name (emoji), marks and joiners stay inside.
    ['Dana \u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}', 'Dana \u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}'],
    ['\u0410\u043D\u043D\u0430\u0301', '\u0410\u043D\u043D\u0430\u0301'],
    ['a\u034Fb', 'a\u034Fb'],
    ['x\uFE0F', 'x\uFE0F'],
    // 023 X-8: invisible characters inside a name stay allowed.
    ['\u0639\u0644\u064A\u061C\u0645\u062D\u0645\u062F', '\u0639\u0644\u064A\u061C\u0645\u062D\u0645\u062F'],
    ['Dana \u200F\u05D3\u05E0\u05D4', 'Dana \u200F\u05D3\u05E0\u05D4'],
  ])('accepts %j', (value, expected) => {
    expect(readDisplayName(value)).toBe(expected)
  })

  it.each([
    null, '', '    ', 'a'.repeat(81), 'Tab\there', 'Line\nbreak', 'Bell\u0085', 'a\u0000b',
    // 023 X-3: the same strings the trigger refuses (cms_my_name.test.sql).
    'Bob\u202Eevil', '\u2068Bob\u2069', '\u200B', '\u00A0\u00A0', 'Bob\u200B', 'a\u2028b', 'Bo\uFEFFb',
    // 023 X-7: names that show as nothing (cms_my_name.test.sql).
    '\u3164', '\u115F\u1160', '\uFFA0', '\u2800', '\u034F', '\u180E', '\uFE0F', '\u{E0041}', '\u00AD', '\u17B4',
    'Bob\u3164', '\u3164Bob', '\uFE0FBob', '\u2800Bob', 'Bob\u2800', 'Bob\u00AD',
    // 023 X-8: the whole of Default_Ignorable_Code_Point, annotation controls, hieroglyph format controls.
    '\u061C', '\u061CBob', 'Bob\u061C', '\u200E', '\u2061', '\uFFF0', 'a\uFFF9b', '\u{13430}', '\u{1BCA0}', '\u{1D173}', '\u{E0001}',
  ])('refuses %j', (value) => {
    expect(readDisplayName(value)).toBeNull()
  })
})

describe('displayNameProblem: the message for a refused name (023)', () => {
  it('tells an empty, a too long and an invalid name apart', async () => {
    const { displayNameProblem } = await import('../app/auth/display-name')

    expect(displayNameProblem('  Olena ')).toBeNull()
    expect(displayNameProblem('   ')).toBe('required')
    expect(displayNameProblem('\u3164')).toBe('required')
    expect(displayNameProblem('a'.repeat(81))).toBe('too_long')
    expect(displayNameProblem('Bob\u202Eevil')).toBe('invalid')
    expect(displayNameProblem('Bob\u3164')).toBe('invalid')
  })
})

describe('the name rule is one set of ranges in the page and in the database (023, X-8)', () => {
  it('lists exactly Default_Ignorable_Code_Point of this engine\'s Unicode tables', async () => {
    const { DEFAULT_IGNORABLE } = await import('../app/auth/display-name')
    const property = /\p{Default_Ignorable_Code_Point}/u
    const listed = (cp: number) => DEFAULT_IGNORABLE.some(([a, b]) => cp >= a && cp <= b)
    const differ: number[] = []

    for (let cp = 0; cp <= 0x10FFFF; cp++) {
      if (cp >= 0xD800 && cp <= 0xDFFF) {
        continue
      }
      if (property.test(String.fromCodePoint(cp)) !== listed(cp)) {
        differ.push(cp)
      }
    }

    expect(differ).toEqual([])
  })

  it('gives cms_display_name_ok (the newest migration) exactly the classes of the page', async () => {
    const { readFileSync, readdirSync } = await import('node:fs')
    const { DISPLAY_NAME_CLASSES } = await import('../app/auth/display-name')
    const dir = fileURLToPath(new URL('../supabase/migrations/', import.meta.url))
    const newest = readdirSync(dir)
      .filter(file => readFileSync(dir + file, 'utf8').includes('function public.cms_display_name_ok'))
      .sort()
      .at(-1)!
    const sql = readFileSync(dir + newest, 'utf8')
    // NUL cannot occur in text: the database's control range starts at U+0001.
    const pg = (n: number) => (n <= 0xFFFF ? `\\u${n.toString(16).toUpperCase().padStart(4, '0')}` : `\\U${n.toString(16).toUpperCase().padStart(8, '0')}`)
    const cls = (ranges: readonly (readonly [number, number])[]) => ranges
      .map(([a, b]) => [Math.max(a, 1), b])
      .map(([a, b]) => (a === b ? pg(a) : `${pg(a)}-${pg(b)}`))
      .join('')

    expect(sql).toContain(`value !~ '[${cls(DISPLAY_NAME_CLASSES.spoofing)}]'`)
    expect(sql).toContain(`value !~ '^[${cls(DISPLAY_NAME_CLASSES.start)}]'`)
    expect(sql).toContain(`value !~ '[${cls(DISPLAY_NAME_CLASSES.end)}]$'`)
    expect(sql).toContain(`value ~ '[^${cls(DISPLAY_NAME_CLASSES.notVisible)}]'`)
    expect([...sql].every(char => char.charCodeAt(0) < 0x80)).toBe(true)
  })
})

describe('isStorageJwtRefusal (storage-api v1.69, 023 S-4)', () => {
  it('tells a refused token from an RLS refusal by the text', async () => {
    const { isStorageJwtRefusal } = await import('../app/data/supabase')

    expect(isStorageJwtRefusal('"exp" claim timestamp check failed')).toBe(true)
    expect(isStorageJwtRefusal('signature verification failed')).toBe(true)
    expect(isStorageJwtRefusal('Invalid Compact JWS')).toBe(true)
    expect(isStorageJwtRefusal('new row violates row-level security policy')).toBe(false)
  })
})


function jwt(claims: Record<string, unknown>): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'none' })}.${part(claims)}.sig`
}

describe('requests of an admin tab go only as its user (023, X-5)', () => {
  const own = jwt({ sub: 'user-a', amr: [{ method: 'password' }] })
  const other = jwt({ sub: 'user-b', amr: [{ method: 'password' }] })
  const recovery = jwt({ sub: 'user-a', amr: [{ method: 'recovery' }] })
  const auth = (token: string) => ({ headers: new Headers({ Authorization: `Bearer ${token}` }) })

  it('lets everything through while no tab user is expected (public pages, the site)', () => {
    expectSessionUser(null)
    expect(tokenFitsTab(other)).toBe(true)
    expect(refuseForeignToken('http://x/rest/v1/rpc/cms_entry_create', 'http://x', { method: 'POST', ...auth(other) })).toBeNull()
  })

  it('accepts only an ordinary token of the tab user', () => {
    expectSessionUser('user-a')
    expect(tokenFitsTab(own)).toBe(true)
    expect(tokenFitsTab(other)).toBe(false)
    expect(tokenFitsTab(recovery)).toBe(false)
    expect(tokenFitsTab(null)).toBe(false)
    expect(tokenFitsTab('sb_publishable_key')).toBe(false)
    expectSessionUser(null)
  })

  it('answers a data request with another token without sending it, as a refused token', async () => {
    expectSessionUser('user-a')

    const rest = refuseForeignToken('http://x/rest/v1/rpc/cms_entry_create', 'http://x', { method: 'POST', ...auth(other) })
    expect(rest?.status).toBe(401)
    expect(await rest?.json()).toMatchObject({ code: 'CMSSW' })

    const storage = refuseForeignToken('http://x/storage/v1/object/cms-media/a.png', 'http://x', { method: 'POST', ...auth(recovery) })
    expect(storage?.status).toBe(400)

    const password = refuseForeignToken('http://x/auth/v1/user', 'http://x', { method: 'PUT', ...auth(other) })
    expect(await password?.json()).toMatchObject({ code: 'cms_session_changed' })

    // The tab user's own requests and the auth server's other calls pass.
    expect(refuseForeignToken('http://x/rest/v1/rpc/cms_entry_create', 'http://x', { method: 'POST', ...auth(own) })).toBeNull()
    expect(refuseForeignToken('http://x/auth/v1/token?grant_type=password', 'http://x', { method: 'POST', ...auth(other) })).toBeNull()
    expect(refuseForeignToken('http://x/auth/v1/user', 'http://x', { method: 'GET', ...auth(other) })).toBeNull()
    expectSessionUser(null)
  })
})

describe('useAdminRecovery.endLeftover (023, X-1 / C-1)', () => {
  it('ends only a recovery session, by its own identity', async () => {
    vi.resetModules()
    const endRecoverySession = vi.fn(async () => true)
    const sessionIdentity = vi.fn()
    vi.doMock('../app/data/supabase-auth', () => ({ endRecoverySession, sessionIdentity }))
    const { useAdminRecovery } = await import('../app/admin/useAdminRecovery')
    const recovery = useAdminRecovery()

    sessionIdentity.mockResolvedValueOnce({ userId: 'a', email: 'a@x', sessionId: 's1', recovery: false })
    await expect(recovery.endLeftover()).resolves.toBe(true)
    expect(endRecoverySession).not.toHaveBeenCalled()

    sessionIdentity.mockResolvedValueOnce(null)
    await expect(recovery.endLeftover()).resolves.toBe(true)
    expect(endRecoverySession).not.toHaveBeenCalled()

    const left = { userId: 'a', email: 'a@x', sessionId: 's2', recovery: true }
    sessionIdentity.mockResolvedValueOnce(left)
    await recovery.endLeftover()
    expect(endRecoverySession).toHaveBeenCalledWith(left)
    vi.doUnmock('../app/data/supabase-auth')
  })
})

describe('the unload release (023, R-C-3)', () => {
  it('sends with the cached token of the tab user only', async () => {
    vi.resetModules()
    const fetchMock = vi.fn(async () => new Response(null))
    vi.stubGlobal('fetch', fetchMock)
    vi.doMock('../app/data/supabase', () => ({ readSupabasePublicConfig: () => ({ url: 'http://x', key: 'k' }) }))
    let token = ''
    vi.doMock('../app/data/supabase-auth', () => ({ getSupabaseAuthClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: token } } }) } }) }))
    const guard = await import('../app/data/session-guard')
    const { createUnloadRelease } = await import('../app/data/unload-release')
    const unload = createUnloadRelease()

    guard.expectSessionUser('user-a')
    token = jwt({ sub: 'user-b' })
    await unload.prepare()
    unload.release('cms_page_lock_release', {})
    expect(fetchMock).not.toHaveBeenCalled()

    token = jwt({ sub: 'user-a', amr: [{ method: 'password' }] })
    await unload.prepare()
    unload.release('cms_page_lock_release', {})
    expect(fetchMock).toHaveBeenCalledOnce()

    guard.expectSessionUser(null)
    vi.unstubAllGlobals()
    vi.doUnmock('../app/data/supabase')
    vi.doUnmock('../app/data/supabase-auth')
  })
})

describe('an open recovery form is not cut by a login in another tab (023, X-1)', () => {
  it('counts a session as in use only with a fresh mark of that session', async () => {
    vi.resetModules()
    const store = new Map<string, string>()
    vi.stubGlobal('window', { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) } })
    vi.doMock('../app/data/supabase-auth', () => ({}))
    const { recoveryFormActive, useAdminRecovery } = await import('../app/admin/useAdminRecovery')

    expect(recoveryFormActive('s1')).toBe(false)
    const release = useAdminRecovery().holdForm({ userId: 'a', email: 'a@x', sessionId: 's1', recovery: true })
    expect(recoveryFormActive('s1')).toBe(true)
    expect(recoveryFormActive('s2')).toBe(false)
    expect(recoveryFormActive('s1', Date.now() + 16_000)).toBe(false)
    release()
    expect(recoveryFormActive('s1')).toBe(false)

    vi.unstubAllGlobals()
    vi.doUnmock('../app/data/supabase-auth')
  })

  it('keeps a form in use by its Web Lock while the tab\'s timers do not run (C-6)', async () => {
    vi.resetModules()
    const held = new Set<string>()
    const locks = {
      request: (name: string, callback: () => Promise<void>) => {
        held.add(name)
        return callback().then(() => held.delete(name))
      },
      query: async () => ({ held: [...held].map(name => ({ name })) }),
    }
    vi.stubGlobal('window', { localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } })
    vi.stubGlobal('navigator', { locks })
    vi.useFakeTimers()
    vi.doMock('../app/data/supabase-auth', () => ({}))
    const { recoveryFormInUse, useAdminRecovery } = await import('../app/admin/useAdminRecovery')

    const release = useAdminRecovery().holdForm({ userId: 'a', email: 'a@x', sessionId: 's1', recovery: true })
    // No mark is ever written (the storage drops it), and a minute passes.
    vi.advanceTimersByTime(60_000)
    vi.useRealTimers()
    await expect(recoveryFormInUse('s1')).resolves.toBe(true)
    await expect(recoveryFormInUse('s2')).resolves.toBe(false)
    release()
    await Promise.resolve()
    await expect(recoveryFormInUse('s1')).resolves.toBe(false)

    vi.unstubAllGlobals()
    vi.doUnmock('../app/data/supabase-auth')
  })
})


describe('signing in again survives a failed session read (023, C-5)', () => {
  interface Harness {
    session: ReturnType<typeof import('../app/admin/useAdminSessionEnd').useAdminSessionEnd>
    listeners: Record<string, (event: unknown) => void>
    emit: (identity: unknown, initial?: boolean) => void
    user: { value: { id: string, email: string } | null }
    error: { value: unknown }
    identity: { value: unknown }
    myAccess: ReturnType<typeof vi.fn>
    refresh: ReturnType<typeof vi.fn>
    signIn: ReturnType<typeof vi.fn>
    guards: { resume: ReturnType<typeof vi.fn>, discard: ReturnType<typeof vi.fn>, dirty: boolean }[]
    location: { assign: ReturnType<typeof vi.fn>, replace: ReturnType<typeof vi.fn>, reload: ReturnType<typeof vi.fn> }
  }

  const tick = () => new Promise(resolve => setTimeout(resolve, 0))
  const own = { userId: 'u1', email: 'a@x', sessionId: 's1', recovery: false }

  async function harness(): Promise<Harness> {
    vi.resetModules()
    const { ref } = await import('vue')
    const user = ref<{ id: string, email: string } | null>({ id: 'u1', email: 'a@x' })
    const error = ref<unknown>(null)
    const identity = { value: own as unknown }
    const myAccess = vi.fn(async () => ({ status: 'active' }))
    const refresh = vi.fn(async () => undefined)
    const signIn = vi.fn(async () => ({ ok: true, identity: { id: 'u1', email: 'a@x' } }))
    let listener: ((identity: unknown, initial: boolean) => void) | null = null
    const location = { assign: vi.fn(), replace: vi.fn(), reload: vi.fn() }

    const listeners: Record<string, (event: unknown) => void> = {}
    vi.stubGlobal('window', {
      addEventListener: (name: string, listener: (event: unknown) => void) => {
        listeners[name] = listener
      },
      removeEventListener: vi.fn(),
      location,
    })
    vi.doMock('vue', async () => ({ ...(await vi.importActual<object>('vue')), onMounted: (fn: () => void) => fn(), onBeforeUnmount: () => undefined }))
    // The Nuxt side of the snapshot is one module of our own (session-state.ts).
    vi.doMock('../app/admin/session-state', () => ({
      useAdminSessionState: () => ({
        user,
        refresh: async () => {
          await refresh()
          return !error.value
        },
        putName: vi.fn(),
        route: () => ({ fullPath: '/admin/edit/', path: '/admin/edit/' }),
        href: () => '/admin/login',
      }),
    }))
    vi.doMock('../app/admin/useAdminI18n', () => ({ useAdminI18n: () => ({ t: (key: string) => key }) }))
    vi.doMock('../app/data/repositories/users.repository', () => ({ createUsersRepository: () => ({ myAccess }) }))
    vi.doMock('../app/data/supabase-auth', () => ({
      confirmSession: vi.fn(async () => 'alive'),
      onAuthChange: (callback: typeof listener) => {
        listener = callback
        return () => undefined
      },
      sessionIdentity: vi.fn(async () => identity.value),
      signInWithPassword: signIn,
    }))

    const { registerEditorGuard } = await import('../app/admin/session-end')
    const { useAdminSessionEnd } = await import('../app/admin/useAdminSessionEnd')
    // Both editor hosts (Edit Mode, the entry dialog) register the same guard.
    const guards = [0, 1].map(() => {
      const guard = { resume: vi.fn(), discard: vi.fn(), dirty: true }
      registerEditorGuard({ hasUnsavedWork: () => guard.dirty, suspend: vi.fn(), resume: guard.resume, discard: guard.discard })
      return guard
    })
    const session = useAdminSessionEnd()

    return {
      session,
      listeners,
      emit: (next, initial = false) => listener?.(next, initial),
      user,
      error,
      identity,
      myAccess,
      refresh,
      signIn,
      guards,
      location,
    }
  }

  async function endSession(h: Harness) {
    h.identity.value = null
    h.emit(null)
    await tick()
  }

  function cleanup() {
    vi.unstubAllGlobals()
    for (const path of ['vue', '../app/admin/session-state', '../app/admin/useAdminI18n', '../app/data/repositories/users.repository', '../app/data/supabase-auth']) {
      vi.doUnmock(path)
    }
  }

  it('keeps the dialog, the account and the changes when the read fails, and continues on the next try', async () => {
    const h = await harness()
    await endSession(h)
    expect(h.session.prompt.value).toMatchObject({ email: 'a@x', otherAccount: false, editorWork: true })

    // The correct password; the session snapshot cannot be read (offline): Nuxt
    // reports the error, and the snapshot may even be empty.
    h.identity.value = own
    h.refresh.mockImplementationOnce(async () => {
      h.error.value = new Error('Failed to fetch')
      h.user.value = null
    })
    await h.session.signIn('pw')

    expect(h.session.failure.value).toEqual({ key: 'cms.login.unavailable', password: false })
    expect(h.session.prompt.value).toMatchObject({ email: 'a@x', otherAccount: false })
    expect(h.guards.every(guard => guard.resume.mock.calls.length === 0 && guard.discard.mock.calls.length === 0)).toBe(true)

    // A later event of the same account is not «another account».
    h.emit(own)
    await tick()
    expect(h.session.prompt.value?.otherAccount).toBe(false)

    // The network is back: the next try continues the same work.
    h.refresh.mockImplementationOnce(async () => {
      h.error.value = null
      h.user.value = { id: 'u1', email: 'a@x' }
    })
    await h.session.signIn('pw')

    expect(h.session.prompt.value).toBeNull()
    expect(h.session.failure.value).toBeNull()
    expect(h.guards.every(guard => guard.resume.mock.calls.length === 1 && guard.discard.mock.calls.length === 0)).toBe(true)
    cleanup()
  })

  it('treats a server error of the membership read as a connection failure', async () => {
    const h = await harness()
    await endSession(h)
    h.identity.value = own
    h.myAccess.mockRejectedValueOnce(new CmsDataError('unknown', 'HTTP 503'))
    await h.session.signIn('pw')

    expect(h.session.failure.value).toEqual({ key: 'cms.login.unavailable', password: false })
    expect(h.session.prompt.value).not.toBeNull()
    expect(h.location.assign).not.toHaveBeenCalled()
    cleanup()
  })

  it('puts a wrong password under the field', async () => {
    const h = await harness()
    await endSession(h)
    h.signIn.mockResolvedValueOnce({ ok: false, reason: 'invalid_credentials' })
    await h.session.signIn('nope')

    expect(h.session.failure.value).toEqual({ key: 'cms.relogin.invalid', password: true })
    cleanup()
  })

  it('says another account is active only when the session really is another account', async () => {
    const h = await harness()
    await endSession(h)
    // Another tab signs in as someone else while the dialog signs in.
    h.signIn.mockImplementationOnce(async () => {
      h.identity.value = { userId: 'u2', email: 'b@x', sessionId: 's9', recovery: false }
      return { ok: true, identity: { id: 'u1', email: 'a@x' } }
    })
    await h.session.signIn('pw')

    expect(h.session.prompt.value).toMatchObject({ email: 'a@x', otherAccount: true })
    expect(h.session.failure.value).toBeNull()
    expect(h.guards.every(guard => guard.resume.mock.calls.length === 0)).toBe(true)
    cleanup()
  })

  it('tells a request refused because another account signed in from a connection failure (C-9)', async () => {
    const h = await harness()
    await endSession(h)
    h.identity.value = own
    // Another tab signs in as someone else; the guard refuses the follow-up request.
    h.myAccess.mockImplementationOnce(async () => {
      h.identity.value = { userId: 'u2', email: 'b@x', sessionId: 's9', recovery: false }
      throw new CmsDataError('auth_rejected', 'refused by the session guard')
    })
    await h.session.signIn('pw')

    expect(h.session.prompt.value).toMatchObject({ otherAccount: true })
    expect(h.session.failure.value).toBeNull()
    expect(h.guards.every(guard => guard.resume.mock.calls.length === 0)).toBe(true)
    cleanup()
  })

  it('takes a failed sign-in request with no session yet for a connection failure (C-9)', async () => {
    const h = await harness()
    await endSession(h)
    h.signIn.mockRejectedValueOnce(new CmsDataError('unknown', 'Failed to fetch'))
    await h.session.signIn('pw')

    expect(h.session.failure.value).toEqual({ key: 'cms.login.unavailable', password: false })
    expect(h.session.prompt.value).toMatchObject({ otherAccount: false })
    cleanup()
  })

  it('checks the session again when the page comes back from the back/forward cache', async () => {
    const h = await harness()
    // Restored with unsaved work after another account signed in: the editors pause and the dialog asks.
    h.identity.value = { userId: 'u2', email: 'b@x', sessionId: 's9', recovery: false }
    h.listeners.pageshow?.({ persisted: true })
    await tick()
    await tick()

    expect(h.session.prompt.value).toMatchObject({ email: 'a@x', otherAccount: true })
    cleanup()
  })

  it('leaves for the access screen when the membership ends during the retry', async () => {
    const h = await harness()
    await endSession(h)
    h.identity.value = own
    // Active when asked; suspended before the snapshot is read.
    h.refresh.mockImplementationOnce(async () => {
      h.error.value = null
      h.user.value = null
    })
    await h.session.signIn('pw')

    expect(h.location.assign).toHaveBeenCalledWith('/admin/access')
    expect(h.guards.every(guard => guard.resume.mock.calls.length === 0 && guard.discard.mock.calls.length === 1)).toBe(true)
    cleanup()
  })
})

describe('a slow leave is not taken for a cancelled one (023, C-7)', () => {
  async function leaveWith(prevented: boolean) {
    vi.resetModules()
    vi.useFakeTimers()
    const { ref } = await import('vue')
    const listeners: Record<string, (event: unknown) => void> = {}
    const location = { assign: vi.fn(), replace: vi.fn(), reload: vi.fn() }
    let onAuth: ((identity: unknown, initial: boolean) => void) | null = null
    vi.stubGlobal('window', {
      addEventListener: (name: string, listener: (event: unknown) => void) => {
        listeners[name] = listener
      },
      removeEventListener: vi.fn(),
      location,
    })
    vi.doMock('vue', async () => ({ ...(await vi.importActual<object>('vue')), onMounted: (fn: () => void) => fn(), onBeforeUnmount: () => undefined }))
    vi.doMock('../app/admin/session-state', () => ({
      useAdminSessionState: () => ({
        user: ref({ id: 'u1', email: 'a@x' }),
        refresh: async () => true,
        putName: vi.fn(),
        route: () => ({ fullPath: '/admin/texts', path: '/admin/texts' }),
        href: () => '/admin/login',
      }),
    }))
    vi.doMock('../app/admin/useAdminI18n', () => ({ useAdminI18n: () => ({ t: (key: string) => key }) }))
    vi.doMock('../app/data/repositories/users.repository', () => ({ createUsersRepository: () => ({}) }))
    vi.doMock('../app/data/supabase-auth', () => ({
      confirmSession: vi.fn(),
      onAuthChange: (callback: typeof onAuth) => {
        onAuth = callback
        return () => undefined
      },
      sessionIdentity: vi.fn(async () => null),
      signInWithPassword: vi.fn(),
    }))
    const { useAdminSessionEnd } = await import('../app/admin/useAdminSessionEnd')
    const session = useAdminSessionEnd()

    // Signed out elsewhere, no editor work: the tab leaves for the login.
    onAuth?.(null, false)
    await vi.advanceTimersByTimeAsync(0)
    expect(location.replace).toHaveBeenCalledWith('/admin/login')
    listeners.beforeunload?.({ defaultPrevented: prevented, returnValue: '' })
    await vi.advanceTimersByTimeAsync(5_000)
    const shown = session.prompt.value !== null

    vi.useRealTimers()
    vi.unstubAllGlobals()
    for (const path of ['vue', '../app/admin/session-state', '../app/admin/useAdminI18n', '../app/data/repositories/users.repository', '../app/data/supabase-auth']) {
      vi.doUnmock(path)
    }
    return shown
  }

  it('waits for a load nobody asked about, however long it takes', async () => {
    await expect(leaveWith(false)).resolves.toBe(false)
  })

  it('offers the dialog when a «Leave site?» was answered «Stay»', async () => {
    await expect(leaveWith(true)).resolves.toBe(true)
  })
})

describe('a saved name survives a failed session read (023, C-5, C-11)', () => {
  it('reports the save and puts the stored name into the snapshot it keeps', async () => {
    vi.resetModules()
    const putName = vi.fn()
    vi.doMock('../app/admin/session-state', () => ({ useAdminSessionState: () => ({ refresh: async () => false, putName }) }))
    vi.doMock('../app/data/repositories/users.repository', () => ({ createUsersRepository: () => ({ setMyName: vi.fn(async (name: string) => name) }) }))
    vi.doMock('../app/data/supabase-auth', () => ({ sessionIdentity: vi.fn(async () => ({ userId: 'u1' })), changePassword: vi.fn() }))
    const { useAdminAccount } = await import('../app/admin/useAdminAccount')

    await expect(useAdminAccount().saveName('u1', 'New name')).resolves.toEqual({ ok: true, name: 'New name' })
    expect(putName).toHaveBeenCalledWith('u1', 'New name')

    for (const path of ['../app/admin/session-state', '../app/data/repositories/users.repository', '../app/data/supabase-auth']) {
      vi.doUnmock(path)
    }
  })

  it('changes only the name of that user', async () => {
    const { snapshotWithName } = await import('../app/admin/session-state')
    const snapshot = { authenticated: true, user: { id: 'u1', email: 'a@x', role: 'editor' as const, status: 'active' as const, displayName: 'Old' } }

    expect(snapshotWithName(snapshot, 'u1', 'New')).toEqual({ ...snapshot, user: { ...snapshot.user, displayName: 'New' } })
    expect(snapshotWithName(snapshot, 'u2', 'New')).toBeNull()
    expect(snapshotWithName(null, 'u1', 'New')).toBeNull()
  })
})
