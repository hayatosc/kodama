/** Worker refresh calls Pi's own oauth.refresh and does not keep provider bodies. @module */
import type { OAuthCredential } from '@earendil-works/pi-ai'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { isRecord } from '../../shared/record.ts'
import { refreshOAuth } from './oauth-refresh.ts'
import { REFRESH_REJECTED } from './chatgpt-refresh.ts'

const credential: OAuthCredential = {
  type: 'oauth',
  access: 'access-token-value',
  refresh: 'refresh-token-value',
  expires: 1,
}

afterEach(() => vi.restoreAllMocks())

async function dpopKey(): Promise<Record<string, string>> {
  const generated = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
  ])
  if (!('privateKey' in generated)) throw new Error('DPoP key')
  const jwk = await crypto.subtle.exportKey('jwk', generated.privateKey)
  if (jwk instanceof ArrayBuffer || !jwk.kty || !jwk.crv || !jwk.x || !jwk.y || !jwk.d)
    throw new Error('DPoP key')
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }
}

function proofClaims(proof: string): Record<string, unknown> {
  const encoded = proof.split('.')[1] ?? ''
  const parsed: unknown = JSON.parse(
    atob(
      encoded
        .replaceAll('-', '+')
        .replaceAll('_', '/')
        .padEnd(Math.ceil(encoded.length / 4) * 4, '='),
    ),
  )
  if (!isRecord(parsed)) throw new Error('DPoP proof payload')
  return parsed
}

function requestUrl(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

it('refreshes an Anthropic subscription through Pi and keeps a rotated refresh token', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({
      access_token: 'next-access-token',
      refresh_token: 'next-refresh-token',
      expires_in: 3600,
    }),
  )
  const before = Date.now()
  const next = await refreshOAuth('anthropic', credential, () => 1_700_000_000_000)
  const skew = 5 * 60_000
  expect(next.access).toBe('next-access-token')
  expect(next.refresh).toBe('next-refresh-token')
  expect(next.expires).toBeGreaterThanOrEqual(before + 3600 * 1000 - skew)
  expect(next.expires).toBeLessThanOrEqual(Date.now() + 3600 * 1000 - skew)
})

it('treats an Anthropic invalid_grant as a terminal reauthentication', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({ error: 'invalid_grant' }, { status: 400 }),
  )
  await expect(refreshOAuth('anthropic', credential, Date.now)).rejects.toThrow(REFRESH_REJECTED)
})

it('keeps an xAI refresh token the provider did not rotate', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({ access_token: 'next-access-token', expires_in: 3600 }),
  )
  const next = await refreshOAuth('xai', credential, () => 5_000)
  expect(next.refresh).toBe(credential.refresh)
  expect(next.access).toBe('next-access-token')
})

it('does not refresh an OpenRouter key', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch')
  const permanent = { ...credential, refresh: '', expires: Number.MAX_SAFE_INTEGER }
  await expect(refreshOAuth('openrouter', permanent, Date.now)).resolves.toBe(permanent)
  expect(fetch).not.toHaveBeenCalled()
})

it('keeps a Google DPoP nonce from a successful Pi refresh', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify({ access_token: 'google-access-token', expires_in: 3600 }), {
      status: 200,
      headers: { 'dpop-nonce': 'fresh-nonce' },
    }),
  )
  const next = await refreshOAuth(
    'google-ai-ultra',
    {
      ...credential,
      clientId: 'desktop-client',
      clientSecret: 'desktop-secret',
      dpopKey: await dpopKey(),
    },
    () => 5_000,
  )
  expect(next.dpopNonce).toBe('fresh-nonce')
  expect(next.access).toBe('google-access-token')
  expect(next.clientId).toBe('desktop-client')
})

it('retries a Google DPoP proof with the server clock', async () => {
  const proofs: string[] = []
  let calls = 0
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const headers = new Headers(init?.headers)
    proofs.push(headers.get('DPoP') ?? '')
    calls += 1
    if (calls === 1)
      return new Response(JSON.stringify({ error: 'invalid_dpop_proof' }), {
        status: 400,
        headers: { date: 'Thu, 01 Jan 2026 00:00:10 GMT' },
      })
    return new Response(JSON.stringify({ access_token: 'google-access-token', expires_in: 3600 }), {
      status: 200,
      headers: { 'dpop-nonce': 'after-retry' },
    })
  })
  const next = await refreshOAuth(
    'google-ai-ultra',
    {
      ...credential,
      clientId: 'desktop-client',
      clientSecret: 'desktop-secret',
      dpopKey: await dpopKey(),
    },
    () => 5_000,
  )
  const serverTime = Math.floor(Date.parse('Thu, 01 Jan 2026 00:00:10 GMT') / 1000)
  expect(proofClaims(proofs[1] ?? '').iat).toBe(serverTime)
  expect(next.dpopNonce).toBe('after-retry')
})

it('refreshes GitHub Copilot through Pi and records the account model list', async () => {
  const calls: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = requestUrl(input)
    calls.push(`${init?.method ?? 'GET'} ${url}`)
    if (url.endsWith('/copilot_internal/v2/token'))
      return Response.json({ token: 'copilot-session-token', expires_at: 1_800_000_000 })
    if (url.endsWith('/models'))
      return Response.json({
        data: [
          {
            id: 'claude-haiku-4.5',
            model_picker_enabled: true,
            capabilities: { type: 'chat', supports: { tool_calls: true } },
            policy: { state: 'enabled' },
          },
          {
            id: 'claude-fable-5.2',
            model_picker_enabled: true,
            capabilities: { type: 'chat', supports: {} },
            policy: { state: 'unconfigured' },
          },
        ],
      })
    if (url.endsWith('/models/claude-fable-5.2/policy')) return Response.json({ state: 'enabled' })
    return Response.json({ error: 'unexpected' }, { status: 500 })
  })
  const next = await refreshOAuth('github-copilot', credential, () => 5_000)
  expect(next.access).toBe('copilot-session-token')
  expect(next.refresh).toBe(credential.refresh)
  expect(next.availableModelIds).toEqual(['claude-haiku-4.5', 'claude-fable-5.2'])
  expect(calls).toEqual([
    'GET https://api.github.com/copilot_internal/v2/token',
    'GET https://api.individual.githubcopilot.com/models',
  ])
})

it('refreshes Radius through the gateway stored on the credential', async () => {
  const calls: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    calls.push(requestUrl(input))
    return Response.json({
      access_token: 'radius-access-token',
      refresh_token: 'radius-refresh-token',
      expires_in: 3600,
    })
  })
  const next = await refreshOAuth(
    'radius',
    { ...credential, gateway: 'https://gateway.example' },
    () => 5_000,
  )
  expect(next.access).toBe('radius-access-token')
  expect(calls[0]).toBe('https://gateway.example/v1/oauth/token')
})

it('treats a Kimi 401 as a dead grant', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 401 }))
  await expect(refreshOAuth('kimi-coding', credential, Date.now)).rejects.toThrow(REFRESH_REJECTED)
})

it('treats a GitHub Copilot 401 as a dead grant', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('Bad credentials', { status: 401 }))
  await expect(refreshOAuth('github-copilot', credential, Date.now)).rejects.toThrow(
    REFRESH_REJECTED,
  )
})

it('treats a Radius 401 as a dead grant', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 401 }))
  await expect(
    refreshOAuth('radius', { ...credential, gateway: 'https://gateway.example' }, Date.now),
  ).rejects.toThrow(REFRESH_REJECTED)
})

it('rejects a provider Pi has no subscription refresh for', async () => {
  await expect(refreshOAuth('groq', credential, Date.now)).rejects.toThrow(
    'credential_unavailable: unsupported OAuth provider',
  )
})
