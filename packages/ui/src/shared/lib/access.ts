/**
 * Cloudflare Access authentication for the UI Worker. Access signs every request it lets through
 * with an RS256 JWT (`Cf-Access-Jwt-Assertion`); the Worker verifies it with `jose` against the
 * team's published keys, audience, and issuer before any `AgentService` call. The installation
 * has one operator: whoever Access admits to the application.
 *
 * @see https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/
 *
 * @module
 */

import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose'

/** The person Access admitted. */
export type Operator = {
  /** The Access identity's email, or `dev` while developing without Access. */
  email: string
}

/** Where Access settings and keys come from; tests pass their own. */
export type AccessConfig = {
  /** The team domain, such as `example.cloudflareaccess.com`. */
  teamDomain: string
  /** The application's audience (AUD) tag. */
  audience: string
  /** The team's signing keys; by default, read from its certs endpoint. */
  keys?: JWTVerifyGetKey
  /** The time tokens are checked against; by default, now. */
  now?: Date
}

/** Why a request was refused; the message never repeats the token. */
export class AccessError extends Error {
  override name = 'AccessError'
}

const teamKeys = new Map<string, JWTVerifyGetKey>()

/** The team's keys from its certs endpoint, kept per team so the cache outlives one request. */
function remoteKeys(teamDomain: string): JWTVerifyGetKey {
  let keys = teamKeys.get(teamDomain)
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`))
    teamKeys.set(teamDomain, keys)
  }
  return keys
}

/**
 * Verify an Access JWT and return the operator it names.
 *
 * @throws {@link AccessError} When the token is malformed, signed by an unknown key, expired, not
 * yet valid, issued for another team or application, or names no identity.
 */
export async function verifyAccessToken(token: string, config: AccessConfig): Promise<Operator> {
  let email: unknown
  try {
    const { payload } = await jwtVerify(token, config.keys ?? remoteKeys(config.teamDomain), {
      algorithms: ['RS256'],
      issuer: `https://${config.teamDomain}`,
      audience: config.audience,
      requiredClaims: ['exp'],
      ...(config.now ? { currentDate: config.now } : {}),
    })
    email = payload.email
  } catch (error) {
    if (error instanceof errors.JOSEError)
      throw new AccessError(`Invalid Access token (${error.code})`, { cause: error })
    throw error
  }
  if (typeof email !== 'string' || email === '')
    throw new AccessError('Access token without an identity')
  return { email }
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
  options: { dev: boolean; keys?: JWTVerifyGetKey; now?: Date },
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
    ...(options.keys ? { keys: options.keys } : {}),
    ...(options.now ? { now: options.now } : {}),
  })
}
