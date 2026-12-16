/** Real loopback HTTP fixtures for CLI OAuth, without a browser or external services. @module */
import { once } from 'node:events'
import { request } from 'node:http'
import { createConnection } from 'node:net'
import { describe, expect, it, vi } from 'vite-plus/test'
import * as v from 'valibot'
import { loginMcp } from './mcp-login.ts'

function fixture(clientId = 'native-client', scope = 'read') {
  const auth = vi.fn(async (value: unknown) => {
    const input = v.parse(
      v.object({
        operation: v.string(),
        loopbackRedirectUri: v.string(),
        browserNonce: v.string(),
        state: v.optional(v.string()),
        code: v.optional(v.string()),
        denied: v.optional(v.boolean()),
      }),
      value,
    )
    expect(input.browserNonce.length).toBeGreaterThanOrEqual(32)
    if (input.operation === 'begin-loopback') {
      return {
        authorizationUrl: `https://as.example.com/authorize?${new URLSearchParams({ state: 'state-fixture-with-32-characters-minimum', redirect_uri: input.loopbackRedirectUri }).toString()}`,
        consent: {
          serverId: 'server',
          issuer: 'https://as.example.com',
          resource: 'https://mcp.example.com/mcp',
          clientId,
          scope,
          redirectUri: input.loopbackRedirectUri,
        },
      }
    }
    return input.denied ? { status: 'denied' } : { status: 'completed', credentialId: 'vault-id' }
  })
  return { serverId: 'server', signal: AbortSignal.timeout(10_000), auth, notify: vi.fn() }
}

function callback(authorizationUrl: string) {
  const authorization = new URL(authorizationUrl)
  const redirect = authorization.searchParams.get('redirect_uri')
  if (!redirect) throw new Error('Missing redirect')
  const url = new URL(redirect)
  url.searchParams.set('state', authorization.searchParams.get('state') ?? '')
  url.searchParams.set('code', 'single-use-code')
  return url
}

/** Probe a new TCP connection, not a reused browser keep-alive socket. */
function connect(url: URL): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(Number(url.port), url.hostname)
    socket.once('error', reject)
    socket.once('connect', () => {
      socket.destroy()
      resolve()
    })
  })
}

describe('CLI MCP login', () => {
  it('binds before browser launch, rejects invalid callbacks, and forwards one valid code without logging it', async () => {
    const options = fixture()
    let endpoint = ''
    const result = await loginMcp({
      ...options,
      async open(url) {
        const valid = callback(url)
        endpoint = valid.origin
        const bad = new URL(valid)
        bad.searchParams.set('state', 'wrong-state')
        expect((await fetch(bad)).status).toBe(400)
        bad.searchParams.set('state', valid.searchParams.get('state') ?? '')
        bad.searchParams.append('code', 'duplicate')
        expect((await fetch(bad)).status).toBe(400)
        bad.searchParams.delete('code')
        bad.searchParams.set('error', '')
        expect((await fetch(bad)).status).toBe(400)
        expect(options.auth).toHaveBeenCalledTimes(1)
        expect((await fetch(valid, { method: 'POST' })).status).toBe(400)
        const response = await fetch(valid)
        expect(response.status).toBe(200)
        expect(response.headers.get('Cache-Control')).toBe('no-store')
        expect(await response.text()).not.toContain('single-use-code')
        expect((await fetch(valid)).status).toBe(400)
      },
    })
    expect(result).toEqual({ status: 'completed', credentialId: 'vault-id' })
    expect(options.auth).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(options.notify.mock.calls)).not.toContain('single-use-code')
    await expect(fetch(endpoint)).rejects.toThrow()
  })

  it('rejects a foreign Host header and repeated state, iss or error parameters', async () => {
    const options = fixture()
    const statusWithHost = (url: URL, host: string) =>
      new Promise<number | undefined>((resolve, reject) => {
        const sent = request(url.href, { headers: { host } }, (response) => {
          response.resume()
          resolve(response.statusCode)
        })
        sent.once('error', reject)
        sent.end()
      })
    const result = await loginMcp({
      ...options,
      async open(url) {
        const valid = callback(url)
        expect(await statusWithHost(valid, 'attacker.example')).toBe(400)
        expect(await statusWithHost(valid, `localhost:${valid.port}`)).toBe(400)
        for (const [key, value] of [
          ['state', valid.searchParams.get('state') ?? ''],
          ['iss', 'https://as.example.com'],
          ['error', 'access_denied'],
        ] as const) {
          const repeated = new URL(valid)
          if (key === 'iss') repeated.searchParams.append(key, value)
          repeated.searchParams.append(key, value)
          if (key === 'error') repeated.searchParams.delete('code')
          if (key === 'error') repeated.searchParams.append(key, value)
          expect((await fetch(repeated)).status, key).toBe(400)
        }
        expect(options.auth).toHaveBeenCalledTimes(1)
        expect((await fetch(valid)).status).toBe(200)
      },
    })
    expect(result).toEqual({ status: 'completed', credentialId: 'vault-id' })
  })

  it.each([
    [
      'plain-http authorization endpoint',
      (url: string) => url.replace('https:', 'http:'),
      (uri: string) => uri,
    ],
    [
      'different redirect_uri',
      (url: string) => url.replace('callback', 'other'),
      (uri: string) => uri,
    ],
    ['different consent redirect', (url: string) => url, (uri: string) => `${uri}/other`],
  ])('refuses a begin response with a %s before opening the browser', async (_name, url, uri) => {
    const options = fixture()
    const auth = async (input: unknown): Promise<unknown> => {
      const started = v.parse(
        v.object({
          authorizationUrl: v.string(),
          consent: v.looseObject({ redirectUri: v.string() }),
        }),
        await options.auth(input),
      )
      return {
        ...started,
        authorizationUrl: url(started.authorizationUrl),
        consent: { ...started.consent, redirectUri: uri(started.consent.redirectUri) },
      }
    }
    const open = vi.fn(async () => {})
    await expect(loginMcp({ ...options, auth, open })).rejects.toThrow(
      'Invalid MCP authorization response',
    )
    expect(open).not.toHaveBeenCalled()
  })

  it('escapes remote consent control characters without changing the browser URL', async () => {
    const options = fixture('native\u001b[2J\u009b31m\nspoof\u202e', 'read\r\t\u2028write')
    await loginMcp({
      ...options,
      async open(url) {
        expect(url).toMatch(/^https:\/\/as\.example\.com\/authorize\?/u)
        expect((await fetch(callback(url))).status).toBe(200)
      },
    })
    const display = options.notify.mock.calls.map(([message]) => message).join('\n')
    expect(display).toContain('Client: native\\u001b[2J\\u009b31m\\u000aspoof\\u202e')
    expect(display).toContain('Scope: read\\u000d\\u0009\\u2028write')
    for (const control of ['\u001b', '\u009b', '\r', '\t', '\u202e', '\u2028'])
      expect(display).not.toContain(control)
  })

  it('forwards denial without exchanging a code', async () => {
    const options = fixture()
    expect(
      await loginMcp({
        ...options,
        async open(url) {
          const denied = callback(url)
          denied.searchParams.delete('code')
          denied.searchParams.set('error', 'access_denied')
          expect((await fetch(denied)).status).toBe(200)
        },
      }),
    ).toEqual({ status: 'denied' })
    expect(options.auth.mock.calls[1]?.[0]).toMatchObject({ denied: true })
  })

  it('fences an unclaimed callback on abort and stops listening before awaiting denial', async () => {
    const options = fixture()
    const controller = new AbortController()
    const opened = Promise.withResolvers<URL>()
    const releaseBrowser = Promise.withResolvers<void>()
    const denying = Promise.withResolvers<void>()
    const releaseDenial = Promise.withResolvers<void>()
    const login = loginMcp({
      ...options,
      signal: controller.signal,
      async open(url) {
        opened.resolve(callback(url))
        await releaseBrowser.promise
      },
      async auth(input) {
        const result = await options.auth(input)
        if (result.status === 'denied') {
          denying.resolve()
          await releaseDenial.promise
        }
        return result
      },
    })
    const cancelled = expect(login).rejects.toThrow('cancelled or expired')
    const url = await opened.promise
    try {
      controller.abort()
      // Browser launch still has control; the listener must already be closed.
      await expect(connect(url)).rejects.toMatchObject({ code: 'ECONNREFUSED' })
      releaseBrowser.resolve()
      await denying.promise
      await expect(fetch(url)).rejects.toThrow()
    } finally {
      releaseBrowser.resolve()
      releaseDenial.resolve()
      await cancelled
    }
    expect(options.auth.mock.calls).toHaveLength(2)
    expect(options.auth.mock.calls[1]?.[0]).toMatchObject({
      operation: 'complete-loopback',
      denied: true,
      issuer: 'https://as.example.com',
    })
  })

  it('stops listening at the ten-minute deadline but finishes the claimed callback', async () => {
    const options = fixture()
    const controller = new AbortController()
    const opened = Promise.withResolvers<URL>()
    const completing = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const deadline = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(controller.signal)
    const login = loginMcp({
      ...options,
      async open(url) {
        opened.resolve(callback(url))
      },
      async auth(input) {
        const result = await options.auth(input)
        if (result.status === 'completed') {
          completing.resolve()
          await release.promise
        }
        return result
      },
    })
    const url = await opened.promise
    const other = createConnection(Number(url.port), url.hostname)
    await once(other, 'connect')
    other.write('GET / HTTP/1.1\r\n')
    const otherClosed = once(other, 'close')
    const callbackResult = fetch(url)
    await completing.promise
    try {
      expect(deadline).toHaveBeenCalledWith(600_000)
      controller.abort()
      await expect(connect(url)).rejects.toMatchObject({ code: 'ECONNREFUSED' })
      release.resolve()
      const [result, response] = await Promise.all([login, callbackResult])
      expect(result).toEqual({ status: 'completed', credentialId: 'vault-id' })
      expect(response.status).toBe(200)
      expect(await response.text()).toContain('Authorization processed')
      expect(options.auth.mock.calls).toHaveLength(2)
      await otherClosed
    } finally {
      deadline.mockRestore()
      release.resolve()
      other.destroy()
    }
  })

  it('does not retry an uncertain completion or leak its diagnostic', async () => {
    const options = fixture()
    options.auth
      .mockImplementationOnce(async (value) => {
        const input = v.parse(v.object({ loopbackRedirectUri: v.string() }), value)
        return {
          authorizationUrl: `https://as.example.com/authorize?${new URLSearchParams({ state: 'state-fixture-with-32-characters-minimum', redirect_uri: input.loopbackRedirectUri }).toString()}`,
          consent: {
            serverId: 'server',
            issuer: 'https://as.example.com',
            resource: 'https://mcp.example.com/mcp',
            clientId: 'native-client',
            scope: '',
            redirectUri: input.loopbackRedirectUri,
          },
        }
      })
      .mockRejectedValueOnce(new Error('secret diagnostic'))
    await expect(
      loginMcp({
        ...options,
        async open(url) {
          const response = await fetch(callback(url))
          expect(response.status).toBe(502)
          expect(await response.text()).not.toContain('secret diagnostic')
        },
      }),
    ).rejects.toThrow('could not be confirmed')
    expect(options.auth).toHaveBeenCalledTimes(2)
  })
})
