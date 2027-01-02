import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose'

export type Operator = {
  email: string
}

type AccessConfig = {
  teamDomain: string
  audience: string
  keys?: JWTVerifyGetKey
  now?: Date
}

export class AccessError extends Error {
  override name = 'AccessError'
}

const teamKeys = new Map<string, JWTVerifyGetKey>()

function remoteKeys(teamDomain: string): JWTVerifyGetKey {
  let keys = teamKeys.get(teamDomain)
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`))
    teamKeys.set(teamDomain, keys)
  }
  return keys
}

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
