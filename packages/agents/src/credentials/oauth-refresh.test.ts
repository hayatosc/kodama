/** Subscription refresh follows each Pi provider's grant and never echoes provider bodies. @module */
import type { OAuthCredential } from '@earendil-works/pi-ai'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { isRecord } from '../lib/record.ts'
import { createDpopKey, googleDpopProof } from './oauth-refresh.ts'
import { REFRESH_REJECTED } from './refresh.ts'
import { refreshOAuth } from './oauth-refresh.ts'

const credential: OAuthCredential = {
  type: 'oauth',
  access: 'access-token-value',
  refresh: 'refresh-token-value',
  expires: 1,
}

afterEach(() => vi.restoreAllMocks())

it('refreshes an Anthropic subscription and keeps a rotated refresh token', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({
      access_token: 'next-access-token',
      refresh_token: 'next-refresh-token',
      expires_in: 3600,
    }),
  )
  const now = 1_700_000_000_000
  const next = await refreshOAuth('anthropic', credential, () => now)
  expect(next.access).toBe('next-access-token')
  expect(next.refresh).toBe('next-refresh-token')
  expect(next.expires).toBe(now + 3600 * 1000 - 5 * 60_000)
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

it('keeps a caller-supplied Google DPoP iat and a nonce from the first successful refresh', async () => {
  const key = await createDpopKey()
  const proof = await googleDpopProof(key, {
    iat: 1_700_000_000,
    nonce: 'stored-nonce',
    jti: 'proof-id',
  })
  expect(proofClaims(proof).iat).toBe(1_700_000_000)
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify({ access_token: 'google-access-token', expires_in: 3600 }), {
      status: 200,
      headers: { 'dpop-nonce': 'fresh-nonce' },
    }),
  )
  const next = await refreshOAuth(
    'google-ai-ultra',
    { ...credential, clientId: 'desktop-client', clientSecret: 'desktop-secret', dpopKey: key },
    () => 5_000,
  )
  expect(next.dpopNonce).toBe('fresh-nonce')
  expect(next.access).toBe('google-access-token')
})

it('retries a Google DPoP proof with the server clock instead of overwriting it', async () => {
  const key = await createDpopKey()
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
    { ...credential, clientId: 'desktop-client', clientSecret: 'desktop-secret', dpopKey: key },
    () => 5_000,
  )
  const serverTime = Math.floor(Date.parse('Thu, 01 Jan 2026 00:00:10 GMT') / 1000)
  expect(proofClaims(proofs[1] ?? '').iat).toBe(serverTime)
  expect(next.dpopNonce).toBe('after-retry')
})

it('backfills GitHub Copilot model ids and enables policy-gated models when the list is missing', async () => {
  const calls: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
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
    if (url.endsWith('/models/claude-fable-5.2/policy'))
      return new Response(JSON.stringify({ state: 'enabled' }), { status: 200 })
    return Response.json({ error: 'unexpected' }, { status: 500 })
  })
  const next = await refreshOAuth('github-copilot', credential, () => 5_000)
  expect(next.availableModelIds).toEqual(['claude-haiku-4.5', 'claude-fable-5.2'])
  expect(calls).toContain(
    'POST https://api.individual.githubcopilot.com/models/claude-fable-5.2/policy',
  )
})

it('keeps a recorded GitHub Copilot model list without fetching the catalog again', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(Response.json({ token: 'copilot-session-token', expires_at: 1_800_000_000 }))
  const next = await refreshOAuth(
    'github-copilot',
    { ...credential, availableModelIds: ['claude-haiku-4.5'] },
    () => 5_000,
  )
  expect(next.availableModelIds).toEqual(['claude-haiku-4.5'])
  expect(fetch).toHaveBeenCalledOnce()
})

it('rejects a provider Pi has no subscription refresh for', async () => {
  await expect(refreshOAuth('groq', credential, Date.now)).rejects.toThrow(
    'credential_unavailable: unsupported OAuth provider',
  )
})
