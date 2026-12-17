/** Subscription refresh follows each Pi provider's grant and never echoes provider bodies. @module */
import type { OAuthCredential } from '@earendil-works/pi-ai'
import { afterEach, expect, it, vi } from 'vite-plus/test'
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

it('rejects a provider Pi has no subscription refresh for', async () => {
  await expect(refreshOAuth('groq', credential, Date.now)).rejects.toThrow(
    'credential_unavailable: unsupported OAuth provider',
  )
})
