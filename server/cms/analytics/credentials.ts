/**
 * Configuration of the GA4 reports (013): property ID and the service account
 * key, both server-only (runtimeConfig `cms.analyticsPropertyId`,
 * `cms.analyticsCredentials`). Values never leave this module in a response or
 * a log: callers only see the status.
 */

export interface Ga4Credentials {
  clientEmail: string
  privateKey: string
}

export type Ga4Setup =
  | { status: 'ready', propertyId: string, credentials: Ga4Credentials }
  | { status: 'not_configured' }
  | { status: 'misconfigured', reason: 'property' | 'credentials' | 'incomplete' }

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  }
  catch {
    return null
  }
}

/**
 * The service account key as Google gives it (a JSON file), pasted raw or
 * base64-encoded. A private key pasted with literal `\n` sequences is fixed.
 */
export function parseCredentials(raw: string): Ga4Credentials | null {
  const text = raw.trim()
  let value = text.startsWith('{') ? parseJson(text) : null

  if (value === null && /^[A-Za-z0-9+/=_-]+$/.test(text)) {
    value = parseJson(Buffer.from(text, 'base64').toString('utf8'))
  }

  if (typeof value !== 'object' || value === null) {
    return null
  }

  const { client_email: clientEmail, private_key: privateKey } = value as Record<string, unknown>

  if (typeof clientEmail !== 'string' || typeof privateKey !== 'string' || !clientEmail.includes('@')) {
    return null
  }

  const key = privateKey.replace(/\\n/g, '\n')
  return key.includes('PRIVATE KEY') ? { clientEmail, privateKey: key } : null
}

/** `123456789` or `properties/123456789`. */
export function parsePropertyId(raw: string): string | null {
  const match = /^(?:properties\/)?(\d+)$/.exec(raw.trim())
  return match ? match[1]! : null
}

/**
 * Nuxt parses runtime config from the environment: a numeric property ID
 * arrives as a number, a raw JSON key as an object. Back to text either way.
 */
function asText(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim()
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }

  if (typeof value === 'object' && value !== null) {
    return JSON.stringify(value)
  }

  return ''
}

export function readGa4Setup(rawPropertyId: unknown, rawCredentials: unknown): Ga4Setup {
  const propertyId = asText(rawPropertyId)
  const credentials = asText(rawCredentials)
  const hasProperty = Boolean(propertyId)
  const hasCredentials = Boolean(credentials)

  if (!hasProperty && !hasCredentials) {
    return { status: 'not_configured' }
  }

  if (!hasProperty || !hasCredentials) {
    return { status: 'misconfigured', reason: 'incomplete' }
  }

  const id = parsePropertyId(propertyId)

  if (!id) {
    return { status: 'misconfigured', reason: 'property' }
  }

  const parsed = parseCredentials(credentials)
  return parsed ? { status: 'ready', propertyId: id, credentials: parsed } : { status: 'misconfigured', reason: 'credentials' }
}
