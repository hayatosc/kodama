import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { AccessError, accessToken, authenticate, verifyAccessToken } from './cf-access.js'

const team = 'example.cloudflareaccess.com'
const audience = 'aud-tag'
const now = new Date(1_800_000_000_000)
const seconds = now.getTime() / 1000

const pair = await generateKeyPair('RS256', { extractable: true })
const publicJwk: JWK = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' }
const keys = createLocalJWKSet({ keys: [publicJwk] })

async function token(
  claims: Record<string, unknown> = {},
  header: { alg?: string; kid?: string } = {},
  key: Parameters<SignJWT['sign']>[0] = pair.privateKey,
): Promise<string> {
  return new SignJWT({
    iss: `https://${team}`,
    aud: [audience],
    email: 'operator@example.com',
    exp: seconds + 60,
    ...claims,
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1', ...header })
    .sign(key)
}

const config = { teamDomain: team, audience, keys, now }

describe('verifyAccessToken', () => {
  it('admits a token Access signed for this team and application', async () => {
    expect(await verifyAccessToken(await token(), config)).toEqual({
      email: 'operator@example.com',
    })
  })

  it.each([
    ['an expired token', { exp: seconds - 1 }, 'ERR_JWT_EXPIRED'],
    ['a token without an expiry', { exp: undefined }, 'ERR_JWT_CLAIM_VALIDATION_FAILED'],
    ['a token for later', { nbf: seconds + 60 }, 'ERR_JWT_CLAIM_VALIDATION_FAILED'],
    [
      'another team',
      { iss: 'https://other.cloudflareaccess.com' },
      'ERR_JWT_CLAIM_VALIDATION_FAILED',
    ],
    ['another application', { aud: ['other'] }, 'ERR_JWT_CLAIM_VALIDATION_FAILED'],
  ])('refuses %s', async (_, claims, code) => {
    await expect(verifyAccessToken(await token(claims), config)).rejects.toThrow(
      new AccessError(`Invalid Access token (${code})`),
    )
  })

  it('refuses a token without an identity', async () => {
    await expect(verifyAccessToken(await token({ email: '' }), config)).rejects.toThrow(
      new AccessError('Access token without an identity'),
    )
  })

  it('refuses unknown keys, other algorithms, other signers, and garbage', async () => {
    const refused = (jwt: string) =>
      expect(verifyAccessToken(jwt, config)).rejects.toBeInstanceOf(AccessError)
    await refused(await token({}, { kid: 'k2' }))
    await refused(await token({}, { alg: 'HS256' }, new TextEncoder().encode('x'.repeat(32))))
    const other = await generateKeyPair('RS256')
    await refused(await token({}, {}, other.privateKey))
    const [head, body] = (await token()).split('.')
    await refused(`${head}.${body}.%%%`)
    await refused('not.a-token')
  })

  it('refuses a token whose kid names a key of another type', async () => {
    const ec = await generateKeyPair('ES256', { extractable: true })
    const ecKeys = createLocalJWKSet({ keys: [{ ...(await exportJWK(ec.publicKey)), kid: 'k1' }] })
    await expect(verifyAccessToken(await token(), { ...config, keys: ecKeys })).rejects.toThrow(
      new AccessError('Invalid Access token (ERR_JWKS_NO_MATCHING_KEY)'),
    )
  })
})

describe('team keys', () => {
  afterEach(() => vi.restoreAllMocks())

  it("reads the team's certs endpoint once and reuses the keys", async () => {
    const domain = `keys-${crypto.randomUUID()}.cloudflareaccess.com`
    const fetchKeys = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => Response.json({ keys: [publicJwk] }))
    const remote = { teamDomain: domain, audience, now }
    const jwt = await token({ iss: `https://${domain}` })
    await expect(verifyAccessToken(jwt, remote)).resolves.toEqual({
      email: 'operator@example.com',
    })
    await verifyAccessToken(jwt, remote)
    expect(fetchKeys).toHaveBeenCalledTimes(1)
    expect(fetchKeys).toHaveBeenCalledWith(
      `https://${domain}/cdn-cgi/access/certs`,
      expect.anything(),
    )
  })
})

describe('authenticate', () => {
  const request = (headers: Record<string, string>) => new Request('https://ui.test/', { headers })

  it('reads the header or the CF_Authorization cookie', async () => {
    const jwt = await token()
    expect(accessToken(request({ 'cf-access-jwt-assertion': jwt }))).toBe(jwt)
    expect(accessToken(request({ cookie: `a=b; CF_Authorization=${jwt}` }))).toBe(jwt)
    expect(
      await authenticate(
        request({ cookie: `CF_Authorization=${jwt}` }),
        { teamDomain: team, audience },
        { dev: false, keys, now },
      ),
    ).toEqual({ email: 'operator@example.com' })
  })

  it('is open only in development without Access settings, and fails closed otherwise', async () => {
    const empty = { teamDomain: '', audience: '' }
    expect(await authenticate(request({}), empty, { dev: true })).toEqual({ email: 'dev' })
    await expect(authenticate(request({}), empty, { dev: false })).rejects.toThrow('not configured')
    await expect(
      authenticate(request({}), { teamDomain: team, audience }, { dev: true, keys }),
    ).rejects.toThrow('Missing Access token')
  })
})
