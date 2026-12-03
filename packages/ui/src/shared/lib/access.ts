/**
 * Cloudflare Access authentication for the UI Worker. Access signs every request it lets through
 * with an RS256 JWT (`Cf-Access-Jwt-Assertion`); the Worker verifies its signature against the
 * team's published keys, its audience, issuer, and lifetime, before any `AgentService` call. The
 * installation has one operator: whoever Access admits to the application.
 *
 * @see https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/
 *
 * @module
 */

/** The person Access admitted. */
export type Operator = {
  /** The Access identity's email, or `dev` while developing without Access. */
  email: string
}

/** One public key of the team's JWKS. */
export type AccessKey = JsonWebKey & { kid?: string }

/** Where Access settings and keys come from; tests pass their own. */
export type AccessConfig = {
  /** The team domain, such as `example.cloudflareaccess.com`. */
  teamDomain: string
  /** The application's audience (AUD) tag. */
  audience: string
  /** The team's current public keys; `refresh` asks for keys newer than a cached set. */
  keys: (teamDomain: string, options?: { refresh?: boolean }) => Promise<readonly AccessKey[]>
  /** Seconds since the epoch. */
  now?: () => number
}

/** Why a request was refused; the message never repeats the token. */
export class AccessError extends Error {
  override name = 'AccessError'
}

const decoder = new TextDecoder()

function base64UrlBytes(part: string): Uint8Array<ArrayBuffer> {
  const base64 = part.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function tokenBytes(part: string): Uint8Array<ArrayBuffer> {
  try {
    return base64UrlBytes(part)
  } catch {
    throw new AccessError('Malformed Access token')
  }
}

function jsonPart(part: string): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(decoder.decode(base64UrlBytes(part)))
  } catch {
    throw new AccessError('Malformed Access token')
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new AccessError('Malformed Access token')
  return Object.fromEntries(Object.entries(value))
}

function audiences(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

/**
 * Verify an Access JWT and return the operator it names.
 *
 * @throws {@link AccessError} When the token is malformed, signed by an unknown key, expired, not
 * yet valid, or issued for another team or application.
 */
export async function verifyAccessToken(token: string, config: AccessConfig): Promise<Operator> {
  const parts = token.split('.')
  const [headerPart, payloadPart, signaturePart] = parts
  if (parts.length !== 3 || !headerPart || !payloadPart || !signaturePart)
    throw new AccessError('Malformed Access token')
  const header = jsonPart(headerPart)
  if (header.alg !== 'RS256') throw new AccessError('Unsupported Access token algorithm')
  // Only an RSA key can verify RS256; another type under the same `kid` would fail to import.
  const signedBy = (keys: readonly AccessKey[]) =>
    keys.find((key) => key.kty === 'RSA' && key.kid === header.kid)
  // A key Access rotated in after the keys were cached is found by reading them again.
  const jwk =
    signedBy(await config.keys(config.teamDomain)) ??
    signedBy(await config.keys(config.teamDomain, { refresh: true }))
  if (!jwk) throw new AccessError('Access token signed by an unknown key')
  const key = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  )
  const signature = tokenBytes(signaturePart)
  const signed = new TextEncoder().encode(`${headerPart}.${payloadPart}`)
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, signed)
  if (!valid) throw new AccessError('Invalid Access token signature')

  const payload = jsonPart(payloadPart)
  const now = config.now?.() ?? Math.floor(Date.now() / 1000)
  if (typeof payload.exp !== 'number' || payload.exp <= now)
    throw new AccessError('Expired Access token')
  if (typeof payload.nbf === 'number' && payload.nbf > now)
    throw new AccessError('Access token not valid yet')
  if (payload.iss !== `https://${config.teamDomain}`)
    throw new AccessError('Access token from another team')
  if (!audiences(payload.aud).includes(config.audience))
    throw new AccessError('Access token for another application')
  if (typeof payload.email !== 'string' || payload.email === '')
    throw new AccessError('Access token without an identity')
  return { email: payload.email }
}

/** How long fetched keys are reused; Access rotates them every six weeks with overlap. */
const KEY_CACHE_MS = 10 * 60_000
/** The least age of cached keys a refresh replaces, so tokens with made-up key IDs cannot make
 * every request fetch the keys. */
const KEY_REFRESH_MS = 30_000
const keyCache = new Map<string, { keys: readonly AccessKey[]; at: number }>()
const keyReads = new Map<string, Promise<readonly AccessKey[]>>()

function isKey(value: unknown): value is AccessKey {
  return typeof value === 'object' && value !== null && 'kty' in value && 'kid' in value
}

/**
 * The team's public keys from its certs endpoint, cached for {@link KEY_CACHE_MS}. A `refresh`
 * reads them again once the cached set is {@link KEY_REFRESH_MS} old.
 */
export async function fetchAccessKeys(
  teamDomain: string,
  options: { refresh?: boolean } = {},
): Promise<readonly AccessKey[]> {
  const cached = keyCache.get(teamDomain)
  const age = cached ? Date.now() - cached.at : Infinity
  if (cached && age < (options.refresh ? KEY_REFRESH_MS : KEY_CACHE_MS)) return cached.keys
  const reading = keyReads.get(teamDomain)
  if (reading) return reading
  const read = readAccessKeys(teamDomain).finally(() => keyReads.delete(teamDomain))
  keyReads.set(teamDomain, read)
  return read
}

async function readAccessKeys(teamDomain: string): Promise<readonly AccessKey[]> {
  const response = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`)
  if (!response.ok) throw new AccessError('Access keys are unavailable')
  const body: unknown = await response.json()
  const list =
    typeof body === 'object' && body !== null && 'keys' in body && Array.isArray(body.keys)
      ? body.keys.filter(isKey)
      : []
  keyCache.set(teamDomain, { keys: list, at: Date.now() })
  return list
}

/** The Access token of a request: its header, or the `CF_Authorization` cookie. */
export function accessToken(request: Request): string | undefined {
  const header = request.headers.get('cf-access-jwt-assertion')
  if (header) return header
  const cookie = request.headers.get('cookie') ?? ''
  for (const part of cookie.split(';')) {
    const [name, ...value] = part.trim().split('=')
    if (name === 'CF_Authorization') return value.join('=')
  }
  return undefined
}

/**
 * The operator of a request. While developing without Access settings the operator is `dev`;
 * otherwise missing settings refuse every request, so the UI never runs open by mistake.
 *
 * @throws {@link AccessError} When the request has no valid Access token, or Access is not set up
 * outside development.
 */
export async function authenticate(
  request: Request,
  settings: { teamDomain: string; audience: string } | undefined,
  options: { dev: boolean; keys?: AccessConfig['keys']; now?: () => number },
): Promise<Operator> {
  if (!settings?.teamDomain || !settings.audience) {
    if (options.dev) return { email: 'dev' }
    throw new AccessError('Cloudflare Access is not configured')
  }
  const token = accessToken(request)
  if (!token) throw new AccessError('Missing Access token')
  return verifyAccessToken(token, {
    teamDomain: settings.teamDomain,
    audience: settings.audience,
    keys: options.keys ?? fetchAccessKeys,
    ...(options.now ? { now: options.now } : {}),
  })
}
