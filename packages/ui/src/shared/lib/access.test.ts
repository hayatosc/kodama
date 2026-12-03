import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  AccessError,
  accessToken,
  authenticate,
  fetchAccessKeys,
  verifyAccessToken,
  type AccessKey,
} from './access.js'

const team = 'example.cloudflareaccess.com'
const audience = 'aud-tag'
const now = 1_800_000_000

const pair = await crypto.subtle.generateKey(
  {
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256',
  },
  true,
  ['sign', 'verify'],
)
const publicKey: AccessKey = {
  ...(await crypto.subtle.exportKey('jwk', pair.publicKey)),
  kid: 'k1',
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

const encode = (value: unknown) => base64Url(new TextEncoder().encode(JSON.stringify(value)))

async function token(claims: Record<string, unknown>, header: Record<string, unknown> = {}) {
  const head = encode({ alg: 'RS256', kid: 'k1', ...header })
  const body = encode({
    iss: `https://${team}`,
    aud: [audience],
    email: 'operator@example.com',
    exp: now + 60,
    ...claims,
  })
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    pair.privateKey,
    new TextEncoder().encode(`${head}.${body}`),
  )
  return `${head}.${body}.${base64Url(new Uint8Array(signature))}`
}

const config = { teamDomain: team, audience, keys: async () => [publicKey], now: () => now }

describe('verifyAccessToken', () => {
  it('admits a token Access signed for this team and application', async () => {
    expect(await verifyAccessToken(await token({}), config)).toEqual({
      email: 'operator@example.com',
    })
  })

  it.each([
    ['an expired token', { exp: now - 1 }, 'Expired'],
    ['a token for later', { nbf: now + 60 }, 'not valid yet'],
    ['another team', { iss: 'https://other.cloudflareaccess.com' }, 'another team'],
    ['another application', { aud: ['other'] }, 'another application'],
    ['no identity', { email: '' }, 'without an identity'],
  ])('refuses %s', async (_, claims, message) => {
    await expect(verifyAccessToken(await token(claims), config)).rejects.toThrow(message)
  })

  it('refuses unknown keys, other algorithms, tampering, and garbage', async () => {
    await expect(verifyAccessToken(await token({}, { kid: 'k2' }), config)).rejects.toThrow(
      'unknown key',
    )
    await expect(verifyAccessToken(await token({}, { alg: 'HS256' }), config)).rejects.toThrow(
      'algorithm',
    )
    const [head, , signature] = (await token({})).split('.')
    const forged = `${head}.${encode({ iss: `https://${team}`, aud: audience, email: 'x@y', exp: now + 60 })}.${signature}`
    await expect(verifyAccessToken(forged, config)).rejects.toThrow('signature')
    await expect(verifyAccessToken('not.a-token', config)).rejects.toBeInstanceOf(AccessError)
    const [, body] = (await token({})).split('.')
    await expect(verifyAccessToken(`${head}.${body}.%%%`, config)).rejects.toThrow(
      new AccessError('Malformed Access token'),
    )
  })
})

describe('key rotation', () => {
  afterEach(() => vi.restoreAllMocks())

  it('reads the keys again when a token names a key the cached set lacks', async () => {
    const rotated = { ...publicKey, kid: 'k2' }
    const keys = vi.fn(async (_team: string, options?: { refresh?: boolean }) =>
      options?.refresh ? [publicKey, rotated] : [publicKey],
    )
    const signedByRotated = await token({}, { kid: 'k2' })
    await expect(verifyAccessToken(signedByRotated, { ...config, keys })).resolves.toEqual({
      email: 'operator@example.com',
    })
    expect(keys).toHaveBeenLastCalledWith(team, { refresh: true })
  })

  it('refuses a token whose kid names a key of another type', async () => {
    const keys = async (): Promise<AccessKey[]> => [{ kty: 'EC', crv: 'P-256', kid: 'k1' }]
    await expect(verifyAccessToken(await token({}), { ...config, keys })).rejects.toThrow(
      new AccessError('Access token signed by an unknown key'),
    )
  })

  it('refreshes cached keys at most once per 30 seconds', async () => {
    const domain = `rotation-${crypto.randomUUID()}.cloudflareaccess.com`
    const fetchKeys = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => Response.json({ keys: [publicKey] }))
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    await fetchAccessKeys(domain)
    await fetchAccessKeys(domain, { refresh: true })
    expect(fetchKeys).toHaveBeenCalledTimes(1)
    clock.mockReturnValue(1_000_000 + 30_000)
    await fetchAccessKeys(domain, { refresh: true })
    expect(fetchKeys).toHaveBeenCalledTimes(2)
    await fetchAccessKeys(domain)
    expect(fetchKeys).toHaveBeenCalledTimes(2)
  })

  it('shares one read of the keys between concurrent refreshes', async () => {
    const domain = `rotation-${crypto.randomUUID()}.cloudflareaccess.com`
    let answer: (response: Response) => void = () => {}
    const fetchKeys = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    const reads = [fetchAccessKeys(domain), fetchAccessKeys(domain, { refresh: true })]
    answer(Response.json({ keys: [publicKey] }))
    expect(await Promise.all(reads)).toEqual([[publicKey], [publicKey]])
    expect(fetchKeys).toHaveBeenCalledTimes(1)

    fetchKeys.mockRejectedValueOnce(new TypeError('network down'))
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10 * 60_000)
    await expect(fetchAccessKeys(domain)).rejects.toThrow('network down')
    fetchKeys.mockImplementation(async () => Response.json({ keys: [publicKey] }))
    await expect(fetchAccessKeys(domain)).resolves.toEqual([publicKey])
    expect(fetchKeys).toHaveBeenCalledTimes(3)
  })
})

describe('authenticate', () => {
  const request = (headers: Record<string, string>) => new Request('https://ui.test/', { headers })

  it('reads the header or the CF_Authorization cookie', async () => {
    const jwt = await token({})
    expect(accessToken(request({ 'cf-access-jwt-assertion': jwt }))).toBe(jwt)
    expect(accessToken(request({ cookie: `a=b; CF_Authorization=${jwt}` }))).toBe(jwt)
    expect(
      await authenticate(
        request({ cookie: `CF_Authorization=${jwt}` }),
        { teamDomain: team, audience },
        { dev: false, keys: config.keys, now: config.now },
      ),
    ).toEqual({ email: 'operator@example.com' })
  })

  it('is open only in development without Access settings, and fails closed otherwise', async () => {
    const empty = { teamDomain: '', audience: '' }
    expect(await authenticate(request({}), empty, { dev: true })).toEqual({ email: 'dev' })
    await expect(authenticate(request({}), empty, { dev: false })).rejects.toThrow('not configured')
    await expect(
      authenticate(request({}), { teamDomain: team, audience }, { dev: true, keys: config.keys }),
    ).rejects.toThrow('Missing Access token')
  })
})
