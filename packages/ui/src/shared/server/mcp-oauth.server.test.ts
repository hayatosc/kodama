import { describe, expect, it, vi } from 'vite-plus/test'
import {
  ensureMcpBrowserNonce,
  handleMcpOAuthCallback,
  isPublicMcpMetadataRequest,
  readMcpBrowserNonce,
  requireSameOrigin,
} from './mcp-oauth.server.js'
import type { Cookies } from '@sveltejs/kit'

const NONCE = 'a'.repeat(43)
const STATE = 'b'.repeat(43)
const TX_ID = '019abf00-0000-7000-8000-000000000010'
const SERVER_ID = '019abf00-0000-7000-8000-000000000015'
const CREDENTIAL_ID = '019abf00-0000-7000-8000-000000000020'
const REQUEST_ID = '019abf00-0000-7000-8000-000000000030'

function mockCookies(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial))
  const calls: { name: string; value: string; opts: unknown }[] = []
  const cookies: Cookies = {
    get: (name) => store.get(name),
    getAll: () => [...store.entries()].map(([name, value]) => ({ name, value })),
    set: (name, value, opts) => {
      store.set(name, value)
      calls.push({ name, value, opts })
    },
    delete: (name) => {
      store.delete(name)
    },
    parse: (str) => {
      const pair = str.split(';', 1)[0] ?? ''
      const eq = pair.indexOf('=')
      return eq >= 0
        ? { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1) }
        : { name: pair.trim(), value: undefined }
    },
    serialize: (name, value) => `${name}=${value}`,
  }
  return { cookies, calls }
}

describe('isPublicMcpMetadataRequest', () => {
  it('allows only GET and HEAD on /oauth/mcp-client.json', () => {
    const url = new URL('https://kodama.example.com/oauth/mcp-client.json')
    expect(isPublicMcpMetadataRequest(new Request(url, { method: 'GET' }), url)).toBe(true)
    expect(isPublicMcpMetadataRequest(new Request(url, { method: 'HEAD' }), url)).toBe(true)
    expect(isPublicMcpMetadataRequest(new Request(url, { method: 'POST' }), url)).toBe(false)
    const other = new URL('https://kodama.example.com/auth/mcp/callback')
    expect(isPublicMcpMetadataRequest(new Request(other, { method: 'GET' }), other)).toBe(false)
  })
})

describe('requireSameOrigin', () => {
  const target = new URL('https://kodama.example.com/_app/remote/foo')

  it('accepts exact same-origin requests', () => {
    const request = new Request(target, {
      method: 'POST',
      headers: {
        origin: 'https://kodama.example.com',
        'sec-fetch-site': 'same-origin',
      },
    })
    expect(() => requireSameOrigin(request, target)).not.toThrow()
  })

  it('rejects missing, null, prefixed, cross-site, or cross-origin requests', () => {
    const badHeaders: Record<string, string>[] = [
      {},
      { origin: 'null' },
      { origin: 'https://kodama.example.com.attacker.test' },
      { origin: 'http://kodama.example.com' },
      { origin: 'https://sub.kodama.example.com' },
      { origin: 'https://kodama.example.com', 'sec-fetch-site': 'cross-site' },
      { origin: 'https://kodama.example.com', 'sec-fetch-site': 'same-site' },
    ]
    for (const headers of badHeaders) {
      const request = new Request(target, { method: 'POST', headers })
      expect(() => requireSameOrigin(request, target)).toThrow()
    }
  })
})

describe('browser-binding cookies', () => {
  it('uses __Host- Secure HttpOnly SameSite=Lax cookie on HTTPS', () => {
    const { cookies, calls } = mockCookies()
    const url = new URL('https://kodama.example.com/settings')
    const nonce = ensureMcpBrowserNonce(cookies, url, false)
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{32,256}$/)
    expect(calls[0]).toEqual({
      name: '__Host-kodama_mcp_oauth',
      value: nonce,
      opts: {
        path: '/',
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        maxAge: 600,
      },
    })
    expect(readMcpBrowserNonce(cookies, url, false)).toBe(nonce)
  })

  it('uses non-__Host dev cookie only when isDev is true on HTTP and refuses HTTP outside dev', () => {
    const { cookies, calls } = mockCookies()
    const httpUrl = new URL('http://127.0.0.1:5173/')
    expect(() => ensureMcpBrowserNonce(cookies, httpUrl, false)).toThrow()
    const nonce = ensureMcpBrowserNonce(cookies, httpUrl, true)
    expect(calls[0]).toMatchObject({
      name: 'kodama_mcp_oauth',
      value: nonce,
      opts: { httpOnly: true, secure: false, sameSite: 'lax', path: '/', maxAge: 600 },
    })
    expect(readMcpBrowserNonce(cookies, httpUrl, true)).toBe(nonce)
    expect(readMcpBrowserNonce(cookies, httpUrl, false)).toBeUndefined()
  })

  it('reuses a valid existing nonce and rejects malformed cookie values', () => {
    const url = new URL('https://kodama.example.com/')
    const existing = mockCookies({ '__Host-kodama_mcp_oauth': NONCE })
    expect(ensureMcpBrowserNonce(existing.cookies, url, false)).toBe(NONCE)
    const bad = mockCookies({ '__Host-kodama_mcp_oauth': 'short' })
    expect(readMcpBrowserNonce(bad.cookies, url, false)).toBeUndefined()
    expect(ensureMcpBrowserNonce(bad.cookies, url, false)).not.toBe('short')
  })
})

describe('handleMcpOAuthCallback', () => {
  it('forwards exact iss without substituting one and returns closed result with no-store headers', async () => {
    const complete = vi.fn(async () => ({
      status: 'completed',
      transactionId: TX_ID,
      serverId: SERVER_ID,
      requestId: REQUEST_ID,
      credentialId: CREDENTIAL_ID,
      expiryKnown: true,
      discovery: 'discovered',
    }))
    const sync = vi.fn()
    const result = await handleMcpOAuthCallback({
      url: new URL(
        `https://kodama.example.com/auth/mcp/callback?code=auth-code&state=${STATE}&iss=${encodeURIComponent('https://auth.example.com')}`,
      ),
      browserNonce: NONCE,
      complete,
      sync,
    })
    expect(complete).toHaveBeenCalledWith({
      operation: 'complete',
      state: STATE,
      browserNonce: NONCE,
      code: 'auth-code',
      issuer: 'https://auth.example.com',
    })
    expect(sync).not.toHaveBeenCalled()
    expect(result).toEqual({
      search: `?outcome=completed&tx=${TX_ID}&discovery=discovered`,
      location: `/auth/mcp/result?outcome=completed&tx=${TX_ID}&discovery=discovered`,
      headers: {
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
      },
    })
  })

  it('omits issuer when iss parameter is absent instead of inventing one', async () => {
    const complete = vi.fn(async () => {
      throw new Error('mcp_auth_binding_changed')
    })
    const result = await handleMcpOAuthCallback({
      url: new URL(`https://kodama.example.com/auth/mcp/callback?code=c&state=${STATE}`),
      browserNonce: NONCE,
      complete,
    })
    expect(complete).toHaveBeenCalledWith({
      operation: 'complete',
      state: STATE,
      browserNonce: NONCE,
      code: 'c',
    })
    expect(result.location).toBe('/auth/mcp/result?outcome=binding_changed')
  })

  it('handles denied callbacks and maps coded errors without leaking secrets', async () => {
    const complete = vi.fn(async () => ({
      status: 'denied',
      transactionId: TX_ID,
      serverId: SERVER_ID,
    }))
    const sync = vi.fn()
    const denied = await handleMcpOAuthCallback({
      url: new URL(
        `https://kodama.example.com/auth/mcp/callback?error=access_denied&state=${STATE}`,
      ),
      browserNonce: NONCE,
      complete,
      sync,
    })
    expect(complete).toHaveBeenCalledWith({
      operation: 'complete',
      state: STATE,
      browserNonce: NONCE,
      denied: true,
    })
    expect(sync).not.toHaveBeenCalled()
    expect(denied.location).toBe(`/auth/mcp/result?outcome=denied&tx=${TX_ID}`)

    for (const [errCode, outcome] of [
      ['mcp_auth_callback_invalid', 'invalid_callback'],
      ['mcp_auth_callback_consumed', 'consumed'],
      ['mcp_scope_changed', 'scope_changed'],
      ['mcp_reauth_required', 'reauth_required'],
      ['unexpected_boom', 'failed'],
    ] as const) {
      const res = await handleMcpOAuthCallback({
        url: new URL(`https://kodama.example.com/auth/mcp/callback?code=c&state=${STATE}`),
        browserNonce: NONCE,
        complete: async () => {
          throw new Error(errCode)
        },
        sync,
      })
      expect(res.location).toBe(`/auth/mcp/result?outcome=${outcome}`)
    }
    expect(sync).not.toHaveBeenCalled()
  })

  it('rejects missing cookie, duplicate parameters, or conflicting error+code before calling complete', async () => {
    const complete = vi.fn()
    for (const url of [
      `https://kodama.example.com/auth/mcp/callback?code=c&state=${STATE}&state=${STATE}`,
      `https://kodama.example.com/auth/mcp/callback?code=c&error=denied&state=${STATE}`,
      `https://kodama.example.com/auth/mcp/callback?state=${STATE}`,
      `https://kodama.example.com/auth/mcp/callback?code=c&state=short`,
    ]) {
      const res = await handleMcpOAuthCallback({
        url: new URL(url),
        browserNonce: NONCE,
        complete,
      })
      expect(res.location).toBe('/auth/mcp/result?outcome=invalid_callback')
    }
    const missingCookie = await handleMcpOAuthCallback({
      url: new URL(`https://kodama.example.com/auth/mcp/callback?code=c&state=${STATE}`),
      browserNonce: undefined,
      complete,
    })
    expect(missingCookie.location).toBe('/auth/mcp/result?outcome=invalid_callback')
    expect(complete).not.toHaveBeenCalled()
  })

  it('runs sync with verified serverId for standalone OAuth and records partial or failed sync outcomes', async () => {
    const complete = vi.fn(async () => ({
      status: 'completed',
      transactionId: TX_ID,
      serverId: SERVER_ID,
      requestId: null,
      credentialId: CREDENTIAL_ID,
      expiryKnown: true,
    }))
    const syncSynced = vi.fn(async () => 'synced' as const)
    const ok = await handleMcpOAuthCallback({
      url: new URL(`https://kodama.example.com/auth/mcp/callback?code=c&state=${STATE}`),
      browserNonce: NONCE,
      complete,
      sync: syncSynced,
    })
    expect(syncSynced).toHaveBeenCalledWith({
      serverId: SERVER_ID,
      credentialId: CREDENTIAL_ID,
    })
    expect(ok.location).toBe(`/auth/mcp/result?outcome=completed&tx=${TX_ID}&sync=synced`)

    const syncPartial = vi.fn(async () => 'partial' as const)
    const partial = await handleMcpOAuthCallback({
      url: new URL(`https://kodama.example.com/auth/mcp/callback?code=c&state=${STATE}`),
      browserNonce: NONCE,
      complete,
      sync: syncPartial,
    })
    expect(partial.location).toBe(`/auth/mcp/result?outcome=completed&tx=${TX_ID}&sync=partial`)

    const syncDisabled = vi.fn(async () => 'disabled' as const)
    const disabled = await handleMcpOAuthCallback({
      url: new URL(`https://kodama.example.com/auth/mcp/callback?code=c&state=${STATE}`),
      browserNonce: NONCE,
      complete,
      sync: syncDisabled,
    })
    expect(disabled.location).toBe(`/auth/mcp/result?outcome=completed&tx=${TX_ID}&sync=disabled`)

    const failingSync = vi.fn(async () => {
      throw new Error('discover failed')
    })
    const failed = await handleMcpOAuthCallback({
      url: new URL(`https://kodama.example.com/auth/mcp/callback?code=c&state=${STATE}`),
      browserNonce: NONCE,
      complete,
      sync: failingSync,
    })
    expect(failed.location).toBe(`/auth/mcp/result?outcome=completed&tx=${TX_ID}&sync=failed`)
  })

  it('forwards verified tx UUID on callback errors while omitting unverified tx parameters', async () => {
    for (const [errMessage, expectedLocation] of [
      [`mcp_reauth_required:${TX_ID}`, `/auth/mcp/result?outcome=reauth_required&tx=${TX_ID}`],
      [`mcp_auth_binding_changed:${TX_ID}`, `/auth/mcp/result?outcome=binding_changed&tx=${TX_ID}`],
      [`mcp_auth_callback_consumed:${TX_ID}`, `/auth/mcp/result?outcome=consumed&tx=${TX_ID}`],
      ['mcp_reauth_required:not-a-uuid', '/auth/mcp/result?outcome=reauth_required'],
    ] as const) {
      const res = await handleMcpOAuthCallback({
        url: new URL(`https://kodama.example.com/auth/mcp/callback?code=c&state=${STATE}`),
        browserNonce: NONCE,
        complete: async () => {
          throw new Error(errMessage)
        },
      })
      expect(res.location).toBe(expectedLocation)
    }
  })

  it('handles older AgentService complete responses omitting transactionId and serverId during rolling deploys', async () => {
    const sync = vi.fn()
    const legacyRes = await handleMcpOAuthCallback({
      url: new URL(`https://kodama.example.com/auth/mcp/callback?code=c&state=${STATE}`),
      browserNonce: NONCE,
      complete: async () => ({
        status: 'completed',
        requestId: null,
        credentialId: CREDENTIAL_ID,
        expiryKnown: true,
      }),
      sync,
    })
    expect(sync).not.toHaveBeenCalled()
    expect(legacyRes.location).toBe('/auth/mcp/result?outcome=completed&sync=failed')
  })
})
