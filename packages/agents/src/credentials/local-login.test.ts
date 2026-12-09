/** Node's real Pi OAuth flow accepts a manual redirect without persisting credentials. @module */
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { endpointToken } from '../testing/endpoint-token.ts'
import { apiKeyRegistration, loginRegistration } from './local-login.ts'

const installId = '019a0000-0000-7000-8000-000000000001'
afterEach(() => vi.restoreAllMocks())

const callbackUrl = 'http://127.0.0.1:1455/auth/callback'
const ambiguousFields = [
  'code=code&code=code',
  'code=code&client_id=issued-client',
  'code=code&state=another-login',
  'error=access_denied&error=access_denied',
  'code=code&error=',
  'code=code&error=access_denied',
]

function callback(state: string, fields: string) {
  return `${callbackUrl}?state=${state}&client_id=issued-client&${fields}`
}

function tokenResponse(idToken: string) {
  return Response.json({
    access_token: 'fixture-access',
    token_type: 'Bearer',
    refresh_token: 'fixture-refresh',
    id_token: idToken,
    expires_in: 3600,
    scope: 'openid chatgpt.tokens.use.direct',
  })
}

it('accepts only nonempty API keys and never includes input in errors', () => {
  expect(JSON.parse(apiKeyRegistration('openai', 'request', 'sk-local-test'))).toMatchObject({
    kind: 'api_key',
    secret: 'sk-local-test',
  })
  expect(() => apiKeyRegistration('openai', 'request', '')).toThrow('No API key supplied')
})

it('produces a ChatGPT URL, accepts a pasted redirect, and registers the OAuth result in memory', async () => {
  let authorization: URL | undefined
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    tokenResponse(
      endpointToken(authorization?.searchParams.get('nonce') ?? null, 'issued-client', {
        aud: ['issued-client'],
        azp: 'issued-client',
      }),
    ),
  )
  const json = await loginRegistration(installId, 'login-request', {
    notify(event) {
      if (event.type === 'auth_url') authorization = new URL(event.url)
    },
    async prompt() {
      expect(authorization?.origin).toBe('https://auth.openai.com')
      expect(authorization?.searchParams.get('ext_agent_host_id')).toBe(`urn:uuid:${installId}`)
      expect(authorization?.searchParams.get('agent_name_hint')).toBe('kodama')
      return `http://127.0.0.1:1455/auth/callback?code=test-code&state=${authorization?.searchParams.get('state')}&client_id=issued-client`
    },
  })
  expect(JSON.parse(json)).toMatchObject({
    provider: 'openai',
    kind: 'oauth_subscription',
    requestId: 'login-request',
  })
  const body: { secret: string } = JSON.parse(json)
  expect(JSON.parse(body.secret)).toMatchObject({
    type: 'oauth',
    access: 'fixture-access',
    refresh: 'fixture-refresh',
    clientId: 'issued-client',
    scopes: ['openid', 'chatgpt.tokens.use.direct'],
  })
  expect(fetch).toHaveBeenCalledOnce()
  expect(fetch).toHaveBeenCalledWith(
    'https://auth.openai.com/api/accounts/oauth/token',
    expect.objectContaining({ method: 'POST', redirect: 'error' }),
  )
})

it('keeps the loopback login open after unbound denials and ambiguous callbacks', async () => {
  let state = ''
  let nonce: string | null = null
  const statuses: number[] = []
  const loopback = globalThis.fetch
  const exchange = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => tokenResponse(endpointToken(nonce, 'issued-client')))
  const registration = await loginRegistration(installId, 'browser-callback', {
    notify(event) {
      if (event.type === 'auth_url') {
        const request = new URL(event.url)
        state = request.searchParams.get('state') ?? ''
        nonce = request.searchParams.get('nonce')
      }
    },
    async prompt() {
      const denial = new URL(callbackUrl)
      denial.search = '?error=access_denied'
      for (const denialState of [undefined, 'stale']) {
        if (denialState) denial.searchParams.set('state', denialState)
        const response = await loopback(denial)
        expect(response.status).toBe(400)
        expect(await response.text()).toContain(
          denialState ? 'OAuth state mismatch' : 'Missing OAuth state',
        )
      }
      for (const fields of ambiguousFields) {
        const response = await loopback(callback(state, fields))
        statuses.push(response.status)
        await response.body?.cancel()
      }
      expect(exchange).not.toHaveBeenCalled()
      await loopback(callback(state, 'code=fixture-code'))
      return ''
    },
  })
  expect(JSON.parse(registration)).toMatchObject({ kind: 'oauth_subscription' })
  expect(exchange).toHaveBeenCalledOnce()
  expect(statuses).toEqual(ambiguousFields.map(() => 400))
})

it.each(ambiguousFields)('rejects ambiguous pasted fields %s before exchange', async (fields) => {
  let state = ''
  const exchange = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected exchange'))
  await expect(
    loginRegistration(installId, 'ambiguous', {
      notify(event) {
        if (event.type === 'auth_url') state = new URL(event.url).searchParams.get('state') ?? ''
      },
      async prompt() {
        return callback(state, fields)
      },
    }),
  ).rejects.toThrow('stage=redirect_validation; category=invalid_url')
  expect(exchange).not.toHaveBeenCalled()
})

it.each([
  { raw: 'not-a-jwt' },
  { alg: 'none' },
  { claims: { iss: 'other' } },
  { claims: { sub: '' } },
  { claims: { aud: 'another-client' } },
  { claims: { aud: ['issued-client', 'another-client'] } },
  { claims: { azp: 'another-client' } },
  { claims: { exp: 0 } },
  { claims: { iat: null } },
  { claims: { nonce: null } },
])('rejects an invalid endpoint ID token (%j)', async ({ raw, alg, claims }) => {
  let state = ''
  let nonce: string | null = null
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    tokenResponse(raw ?? endpointToken(nonce, 'issued-client', claims, alg)),
  )
  await expect(
    loginRegistration(installId, 'invalid-id-token', {
      notify(event) {
        if (event.type === 'auth_url') {
          const request = new URL(event.url)
          state = request.searchParams.get('state') ?? ''
          nonce = request.searchParams.get('nonce')
        }
      },
      async prompt() {
        return callback(state, 'code=fixture-code')
      },
    }),
  ).rejects.toThrow('stage=token_exchange; category=invalid_token_response')
})

it.each([
  ['manual', undefined, 'missing_state'],
  ['manual', 'stale', 'state_mismatch'],
  ['manual', 'current', 'authorization_rejected'],
  ['browser', 'current', 'authorization_rejected'],
])('validates a %s denial with %s state', async (channel, state, category) => {
  const callback = new URL('http://127.0.0.1:1455/auth/callback?error=access_denied')
  const loopback = globalThis.fetch
  const exchange = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Unexpected token request'))
  await expect(
    loginRegistration(installId, 'denied', {
      notify(event) {
        if (event.type === 'auth_url' && state)
          callback.searchParams.set(
            'state',
            state === 'current' ? (new URL(event.url).searchParams.get('state') ?? '') : state,
          )
      },
      async prompt() {
        if (channel === 'manual') return callback.href
        await loopback(callback)
        return ''
      },
    }),
  ).rejects.toThrow(`category=${category}`)
  expect(exchange).not.toHaveBeenCalled()
})

it.each([
  ['private-provider-token', 500, 'http_500_unclassified'],
  [
    JSON.stringify({ error: 'invalid_grant', error_description: 'private-code private-verifier' }),
    400,
    'http_400_invalid_grant',
  ],
  [JSON.stringify({ error: 'private-token' }), 400, 'http_400_unclassified'],
])(
  'categorizes token exchange without exposing response body %j',
  async (body, status, category) => {
    let state = ''
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, { status }))
    await expect(
      loginRegistration(installId, 'failed-exchange', {
        notify(event) {
          if (event.type === 'auth_url') state = new URL(event.url).searchParams.get('state') ?? ''
        },
        async prompt() {
          return `http://127.0.0.1:1455/auth/callback?code=private-code&state=${state}&client_id=issued-client`
        },
      }),
    ).rejects.toThrow(
      `ChatGPT login failed [stage=token_exchange; category=${category}]. Start a fresh login.`,
    )
  },
)

it.each([
  ['state_mismatch', true],
  ['missing_client_id', false],
])('rejects %s before any token request', async (category, wrongState) => {
  let state = ''
  const fetch = vi.spyOn(globalThis, 'fetch')
  await expect(
    loginRegistration(installId, 'redirect-failure', {
      notify(event) {
        if (event.type === 'auth_url') state = new URL(event.url).searchParams.get('state') ?? ''
      },
      async prompt() {
        return `http://127.0.0.1:1455/auth/callback?code=private-code&state=${wrongState ? 'wrong' : state}`
      },
    }),
  ).rejects.toThrow(
    `ChatGPT login failed [stage=redirect_validation; category=${category}]. Start a fresh login.`,
  )
  expect(fetch).not.toHaveBeenCalled()
})

it('classifies real Pi cancellation without echoing its reason', async () => {
  const abort = new AbortController()
  await expect(
    loginRegistration(installId, 'cancelled', {
      signal: abort.signal,
      notify() {},
      async prompt() {
        abort.abort(new Error('private-abort-reason'))
        return ''
      },
    }),
  ).rejects.toThrow('category=cancelled')
})

it('does not expose a pasted redirect or provider error in a failed login', async () => {
  await expect(
    loginRegistration(installId, 'bad', {
      notify() {},
      async prompt() {
        return 'http://evil.invalid/?code=private-code'
      },
    }),
  ).rejects.toThrow(
    'ChatGPT login failed [stage=redirect_validation; category=wrong_redirect]. Start a fresh login.',
  )
})
