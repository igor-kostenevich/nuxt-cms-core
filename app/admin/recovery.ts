import { useRuntimeConfig } from '#imports'

/**
 * Password recovery by email (023, C-138). Strict: only `true` (or the string
 * `'true'` from the environment) turns it on; a missing value, `false`,
 * `'false'` and anything else leave it off. It only decides what the screens
 * offer — the auth server is the boundary either way.
 */
export function isPasswordRecoveryOn(value: unknown): boolean {
  return value === true || value === 'true'
}

export function passwordRecoveryEnabled(): boolean {
  const cms = useRuntimeConfig().public.cms as { passwordRecovery?: unknown } | undefined
  return isPasswordRecoveryOn(cms?.passwordRecovery)
}

/** What the address of the recovery page carries (the auth server's redirect). */
export interface RecoveryLink {
  /** A PKCE code to exchange (the SDK does it). */
  code: boolean
  /** The server refused the link (used, expired, invalid): its `error_code`, or `error`. */
  error: string | null
}

const LINK_PARAMS = ['code', 'error', 'error_code', 'error_description', 'sb']

/** Reads the query and the fragment: the auth server puts an error into both (023 S-7). */
export function readRecoveryLink(search: string, hash: string): RecoveryLink {
  const query = new URLSearchParams(search)
  const fragment = new URLSearchParams(hash.replace(/^#/, ''))
  const read = (name: string) => query.get(name) || fragment.get(name) || null

  return {
    code: Boolean(read('code')),
    error: read('error_code') ?? read('error'),
  }
}

/** The address without the link's parameters: nothing of the link stays in the bar or the history. */
export function withoutRecoveryParams(path: string, search: string): string {
  const query = new URLSearchParams(search)

  for (const name of LINK_PARAMS) {
    query.delete(name)
  }

  const rest = query.toString()
  return rest ? `${path}?${rest}` : path
}

/** The email typed on the login page, handed to the recovery page in memory (not the URL). */
export const RECOVERY_EMAIL_STATE = 'cms:recovery-email'
