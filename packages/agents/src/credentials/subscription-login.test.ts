/** Signing in with ChatGPT from the UI: the address, the pasted callback, and registration. @module */
import { env, exports } from 'cloudflare:workers'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { managementDb } from '../control-plane/db.ts'
import { installationId } from '../control-plane/installation.service.ts'
import { createAgentModels } from '../control-plane/models.ts'
import { auditStatement } from '../control-plane/audit.service.ts'
import { runBatch } from '../lib/reylo.ts'
import { uuidv7 } from '../lib/uuid.ts'
import { credentialRpc, listCredentials, registeredCredential } from './management.service.ts'
import { findSubscriptionLogin, subscriptionAccount } from './subscription-login.repository.ts'
import { finishSubscriptionLogin, startSubscriptionLogin } from './subscription-login.ts'

const db = managementDb(env.MANAGEMENT_DB)

function call(now = Date.now()) {
  return { db, env, models: createAgentModels(), now, source: 'operator' as const }
}

const token = {
  access_token: 'access-token-value',
  refresh_token: 'refresh-token-value',
  id_token: 'id-token-value',
  token_type: 'Bearer',
  expires_in: 3600,
  scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
}

/** The provider's signing key, published at its JWKS address. */
const signing = await generateKeyPair('RS256')
const jwks = { keys: [{ ...(await exportJWK(signing.publicKey)), kid: 'key-1', alg: 'RS256' }] }

interface IdClaims {
  sub: string
  workspace?: string
  nonce: string
  audience?: string
  issuer?: string
  expiresIn?: string
}

/** An ID token the provider signed for `claims`, valid for the issued client unless changed. */
function idToken(claims: IdClaims, key: CryptoKey = signing.privateKey): Promise<string> {
  return new SignJWT({
    nonce: claims.nonce,
    ...(claims.workspace
      ? { 'https://api.openai.com/auth': { chatgpt_account_id: claims.workspace } }
      : {}),
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'key-1' })
    .setSubject(claims.sub)
    .setIssuer(claims.issuer ?? 'https://auth.openai.com')
    .setAudience(claims.audience ?? 'issued-client')
    .setIssuedAt()
    .setExpirationTime(claims.expiresIn ?? '1h')
    .sign(key)
}

/** Answer the token request with `body`, and the key set request with the provider's keys. */
function provider(body: unknown) {
  return vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (input) =>
      String(input instanceof Request ? input.url : input) ===
      'https://auth.openai.com/.well-known/jwks.json'
        ? Response.json(jwks)
        : Response.json(body),
    )
}

async function started(options: { reauthorizes?: string; clientId?: string | null } = {}) {
  const start = await startSubscriptionLogin(call(), env, 'openai', options.reauthorizes)
  const url = new URL(start.authorizationUrl)
  const callback = new URL('http://127.0.0.1:1455/auth/callback')
  const clientId = options.clientId === undefined ? 'issued-client' : options.clientId
  callback.search = new URLSearchParams({
    code: 'authorization-code',
    state: url.searchParams.get('state') ?? '',
    ...(clientId === null ? {} : { client_id: clientId }),
  }).toString()
  return { start, url, callback, nonce: url.searchParams.get('nonce') ?? '' }
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}

afterEach(() => {
  vi.restoreAllMocks()
})

it('sends the operator to ChatGPT as this installation, with PKCE', async () => {
  const { start, url } = await started()
  expect(url.origin + url.pathname).toBe('https://auth.openai.com/api/accounts/authorize')
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    client_id: 'dynamic_agent_client',
    ext_agent_host_id: `urn:uuid:${await installationId(db, Date.now())}`,
    redirect_uri: 'http://127.0.0.1:1455/auth/callback',
    resource: 'https://api.openai.com/v1',
    response_type: 'code',
    code_challenge_method: 'S256',
  })
  expect(url.searchParams.get('scope')).toContain('chatgpt.tokens.use.direct')
  expect(start.expiresAt).toBeGreaterThan(Date.now())
  expect(start.login).not.toContain(url.searchParams.get('state'))
})

it('registers the subscription from the pasted address, once', async () => {
  const { url, start, callback } = await started()
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(token))
  const registered = await finishSubscriptionLogin(call(), env, {
    login: start.login,
    callbackUrl: ` ${callback.toString()} `,
  })
  expect(registered).toMatchObject({ provider: 'openai', kind: 'oauth_subscription' })
  expect(fetch).toHaveBeenCalledTimes(1)
  const [target, init] = fetch.mock.calls[0] ?? []
  if (!target) throw new Error('Missing token request')
  const request = new Request(target, init)
  expect(request.url).toBe('https://auth.openai.com/api/accounts/oauth/token')
  const body = new URLSearchParams(await request.text())
  expect(body.get('grant_type')).toBe('authorization_code')
  expect(body.get('client_id')).toBe('issued-client')
  expect(body.get('code')).toBe('authorization-code')
  expect(await sha256(body.get('code_verifier') ?? '')).toBe(url.searchParams.get('code_challenge'))

  const again = await finishSubscriptionLogin(call(), env, {
    login: start.login,
    callbackUrl: callback.toString(),
  })
  expect(again.credentialId).toBe(registered.credentialId)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it.each([
  ['state_mismatch', (callback: URL) => callback.searchParams.set('state', 'forged')],
  ['wrong_redirect', (callback: URL) => (callback.port = '1456')],
  ['authorization_rejected', (callback: URL) => callback.searchParams.set('error', 'denied')],
  ['missing_code', (callback: URL) => callback.searchParams.delete('code')],
  ['missing_client_id', (callback: URL) => callback.searchParams.delete('client_id')],
])('refuses a callback with %s before any exchange', async (category, change) => {
  const { start, callback } = await started()
  change(callback)
  const fetch = vi.spyOn(globalThis, 'fetch')
  await expect(
    finishSubscriptionLogin(call(), env, { login: start.login, callbackUrl: callback.toString() }),
  ).rejects.toThrow(`credential_login: ${category}`)
  expect(fetch).not.toHaveBeenCalled()
})

it('refuses a login that was changed or has expired', async () => {
  const { start, callback } = await started()
  // The first character is part of the IV, so changing it always changes the sealed bytes.
  const tampered = `${start.login.startsWith('A') ? 'B' : 'A'}${start.login.slice(1)}`
  await expect(
    finishSubscriptionLogin(call(), env, { login: tampered, callbackUrl: callback.toString() }),
  ).rejects.toThrow('credential_login: invalid_login')
  const now = Date.now.bind(Date)
  vi.spyOn(Date, 'now').mockImplementation(() => now() + 16 * 60_000)
  await expect(
    finishSubscriptionLogin(call(), env, {
      login: start.login,
      callbackUrl: callback.toString(),
    }),
  ).rejects.toThrow('credential_login: expired')
})

it('passes on only a known OAuth error from a rejected exchange', async () => {
  const { start, callback } = await started()
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({ error: 'invalid_grant', error_description: 'do-not-expose' }, { status: 400 }),
  )
  const failure = finishSubscriptionLogin(call(), env, {
    login: start.login,
    callbackUrl: callback.toString(),
  })
  await expect(failure).rejects.toThrow('credential_login: token_rejected_400_invalid_grant')
  await expect(failure).rejects.not.toThrow('do-not-expose')
})

it('lets a finish try again after the provider refused its exchange', async () => {
  const { start, callback } = await started()
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ error: 'slow_down' }, { status: 429 }))
    .mockResolvedValue(Response.json(token))
  const finish = () =>
    finishSubscriptionLogin(call(), env, { login: start.login, callbackUrl: callback.toString() })
  await expect(finish()).rejects.toThrow('credential_login: token_rejected_429')
  expect(await finish()).toMatchObject({ kind: 'oauth_subscription' })
  expect(fetch).toHaveBeenCalledTimes(2)
})

it.each([
  ['network', () => Promise.reject(new TypeError('network down'))],
  ['token_rejected_502', async () => Response.json({}, { status: 502 })],
  [
    'token_rejected_400_invalid_grant',
    async () => Response.json({ error: 'invalid_grant' }, { status: 400 }),
  ],
  [
    'token_rejected_302',
    async () => new Response(null, { status: 302, headers: { location: 'https://auth.example/' } }),
  ],
  ['missing_scope', async () => Response.json({ ...token, scope: 'openid' })],
])(
  'asks to sign in again at once, without a second exchange, after %s',
  async (category, answer) => {
    const { start, callback } = await started()
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(answer)
      .mockResolvedValue(Response.json(token))
    const finish = () =>
      finishSubscriptionLogin(call(), env, { login: start.login, callbackUrl: callback.toString() })
    await expect(finish()).rejects.toThrow(`credential_login: ${category}`)
    await expect(finish()).rejects.toThrow('credential_login: sign_in_again')
    expect(fetch).toHaveBeenCalledTimes(1)
  },
)

it('exchanges the code once when two finishes overlap', async () => {
  const { start, callback } = await started()
  let answer: (response: Response) => void = () => {}
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(() => new Promise((resolve) => (answer = resolve)))
  const finish = () =>
    finishSubscriptionLogin(call(), env, { login: start.login, callbackUrl: callback.toString() })
  const first = finish()
  await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
  const second = finish()
  await new Promise((resolve) => setTimeout(resolve, 50))
  answer(Response.json(token))
  const [a, b] = await Promise.all([first, second])
  expect(b.credentialId).toBe(a.credentialId)
  expect(fetch).toHaveBeenCalledTimes(1)
})

/** `db`, with each statement whose SQL starts with `prefix` passed to `change`. */
function intercepting(
  prefix: string,
  change: (statement: D1PreparedStatement) => D1PreparedStatement,
): D1Database {
  return new Proxy(db, {
    get(target, key) {
      if (key === 'prepare')
        return (sql: string) => {
          const statement = target.prepare(sql)
          return sql.trimStart().startsWith(prefix) ? change(statement) : statement
        }
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/** `statement`, calling `reached` when it is run and running only once `gate` settles. */
function held(
  statement: D1PreparedStatement,
  gate: Promise<unknown>,
  reached: () => void = () => {},
): D1PreparedStatement {
  return new Proxy(statement, {
    get(target, key) {
      if (key === 'bind')
        return (...values: unknown[]) => held(target.bind(...values), gate, reached)
      const value: unknown = Reflect.get(target, key)
      if (typeof value !== 'function') return value
      if (key === 'first' || key === 'all' || key === 'run' || key === 'raw')
        return async (...args: unknown[]) => {
          reached()
          await gate.catch(() => {})
          return Reflect.apply(value, target, args)
        }
      return value.bind(target)
    },
  })
}

it('does not exchange again when another finish registered just before its claim', async () => {
  const { start, callback } = await started()
  let answer: (response: Response) => void = () => {}
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    .mockImplementation(async () => Response.json(token))
  const request = { login: start.login, callbackUrl: callback.toString() }
  const first = finishSubscriptionLogin(call(), env, request)
  await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
  const claiming = Promise.withResolvers<void>()
  const late = intercepting('INSERT INTO subscription_logins', (claim) =>
    held(claim, first, claiming.resolve),
  )
  const second = finishSubscriptionLogin({ ...call(), db: late }, env, request)
  await claiming.promise
  answer(Response.json(token))
  const [a, b] = await Promise.all([first, second])
  expect(b.credentialId).toBe(a.credentialId)
  expect(fetch).toHaveBeenCalledTimes(1)
})

/** `statement`, calling `ran` and failing when it runs. */
function refusing(statement: D1PreparedStatement, ran: () => void = () => {}): D1PreparedStatement {
  return new Proxy(statement, {
    get(target, key) {
      if (key === 'bind') return () => refusing(statement, ran)
      if (key === 'run' || key === 'first' || key === 'all')
        return async () => {
          ran()
          throw new Error('D1 unavailable')
        }
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

it('returns the credential another finish registered even when giving up its claim failed', async () => {
  const { start, callback } = await started()
  let answer: (response: Response) => void = () => {}
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    .mockImplementation(async () => Response.json(token))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const request = { login: start.login, callbackUrl: callback.toString() }
  const first = finishSubscriptionLogin(call(), env, request)
  await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
  const claiming = Promise.withResolvers<void>()
  const late = intercepting('INSERT INTO subscription_logins', (claim) =>
    held(claim, first, claiming.resolve),
  )
  let releases = 0
  const unreleased = new Proxy(late, {
    get(target, key) {
      if (key === 'prepare')
        return (sql: string) =>
          sql.includes('delete_subscription_login_claim.sql')
            ? refusing(target.prepare(sql), () => releases++)
            : target.prepare(sql)
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const second = finishSubscriptionLogin({ ...call(), db: unreleased }, env, request)
  await claiming.promise
  answer(Response.json(token))
  const [a, b] = await Promise.all([first, second])
  expect(b.credentialId).toBe(a.credentialId)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(releases).toBeGreaterThan(0)
})

it('asks to sign in again after a refused exchange whose claim could not be released', async () => {
  const { start, callback } = await started()
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ error: 'slow_down' }, { status: 429 }))
    .mockResolvedValue(Response.json(token))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let releases = 0
  const unreleased = new Proxy(db, {
    get(target, key) {
      if (key === 'prepare')
        return (sql: string) =>
          sql.includes('delete_subscription_login_claim.sql')
            ? refusing(target.prepare(sql), () => releases++)
            : target.prepare(sql)
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const request = { login: start.login, callbackUrl: callback.toString() }
  await expect(
    finishSubscriptionLogin({ ...call(), db: unreleased }, env, request),
  ).rejects.toThrow('credential_login: sign_in_again')
  expect(releases).toBe(3)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('sends no code once the login expired while waiting for the claim', async () => {
  const { start, callback } = await started()
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(token))
  const now = Date.now.bind(Date)
  let shift = 0
  vi.spyOn(Date, 'now').mockImplementation(() => now() + shift)
  // The claim commits just before the login's 15 minutes run out, and returns just after.
  const late = intercepting('INSERT INTO subscription_logins', (statement) =>
    stalled(
      statement,
      Promise.resolve().then(() => (shift += 15 * 60_000)),
      () => {},
    ),
  )
  const request = { login: start.login, callbackUrl: callback.toString() }
  await expect(finishSubscriptionLogin({ ...call(), db: late }, env, request)).rejects.toThrow(
    'credential_login: expired',
  )
  expect(fetch).not.toHaveBeenCalled()
  // The released claim leaves the login expired rather than abandoned.
  await expect(finishSubscriptionLogin(call(), env, request)).rejects.toThrow(
    'credential_login: expired',
  )
})

/** `db`, failing the first `times` reads of one credential by ID once a credential was written. */
function unreadable(times: number): D1Database {
  let written = false
  let left = times
  const unkept = intercepting('UPDATE subscription_logins\nSET sealed_credential', () => {
    throw new Error('D1 unavailable')
  })
  return new Proxy(unkept, {
    get(target, key) {
      if (key === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          const result = await target.batch(statements)
          written = true
          return result
        }
      if (key === 'prepare')
        return (sql: string) => {
          if (written && left > 0 && sql.includes('get_credential_by_id.sql')) {
            left--
            return refusing(target.prepare(sql))
          }
          return target.prepare(sql)
        }
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

it('returns the credential whose registration committed before a read after it failed', async () => {
  const { start, callback } = await started()
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(token))
  const request = { login: start.login, callbackUrl: callback.toString() }
  const registered = await finishSubscriptionLogin({ ...call(), db: unreadable(1) }, env, request)
  expect(registered).toMatchObject({ kind: 'oauth_subscription' })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('lets a finish try again when it cannot tell whether its registration committed', async () => {
  const { start, callback } = await started()
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(token))
  const request = { login: start.login, callbackUrl: callback.toString() }
  const failure = finishSubscriptionLogin({ ...call(), db: unreadable(2) }, env, request)
  await expect(failure).rejects.toThrow('D1 unavailable')
  expect(await finishSubscriptionLogin(call(), env, request)).toMatchObject({
    kind: 'oauth_subscription',
  })
  expect(fetch).toHaveBeenCalledTimes(1)
})

/** `statement`, whose run commits and then loses its answer. */
function answerLost(statement: D1PreparedStatement): D1PreparedStatement {
  return new Proxy(statement, {
    get(target, key) {
      if (key === 'bind') return (...values: unknown[]) => answerLost(target.bind(...values))
      const value: unknown = Reflect.get(target, key)
      if (typeof value !== 'function') return value
      if (key === 'first' || key === 'all' || key === 'run' || key === 'raw')
        return async (...args: unknown[]) => {
          await Reflect.apply(value, target, args)
          throw new Error('D1 answer lost')
        }
      return value.bind(target)
    },
  })
}

it('lets a finish try again when its kept tokens committed but the answer was lost', async () => {
  const { start, callback } = await started()
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(token))
  const lost = intercepting('UPDATE subscription_logins\nSET sealed_credential', answerLost)
  const unregistered = new Proxy(lost, {
    get(target, key) {
      if (key === 'batch')
        return async () => {
          throw new Error('D1 unavailable')
        }
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const request = { login: start.login, callbackUrl: callback.toString() }
  await expect(
    finishSubscriptionLogin({ ...call(), db: unregistered }, env, request),
  ).rejects.toThrow('D1 unavailable')
  expect(await finishSubscriptionLogin(call(), env, request)).toMatchObject({
    kind: 'oauth_subscription',
  })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('returns the credential whose registration committed with its tokens kept, though a read after it failed', async () => {
  const { start, callback } = await started()
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(token))
  let written = false
  let left = 1
  const unreadOnce = new Proxy(db, {
    get(target, key) {
      if (key === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          const result = await target.batch(statements)
          written = true
          return result
        }
      if (key === 'prepare')
        return (sql: string) => {
          if (written && left > 0 && sql.includes('get_credential_by_id.sql')) {
            left--
            return refusing(target.prepare(sql))
          }
          return target.prepare(sql)
        }
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const request = { login: start.login, callbackUrl: callback.toString() }
  expect(await finishSubscriptionLogin({ ...call(), db: unreadOnce }, env, request)).toMatchObject({
    kind: 'oauth_subscription',
  })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('starts an exchange only while it can end within the claim, after recording the start', async () => {
  const { start, callback } = await started()
  let requestId = ''
  const sent: { at: number; claimedAt: number }[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    const login = await findSubscriptionLogin(db, requestId)
    sent.push({ at: Date.now(), claimedAt: login?.claimedAt ?? 0 })
    return Response.json(token)
  })
  const now = Date.now.bind(Date)
  let shift = 0
  vi.spyOn(Date, 'now').mockImplementation(() => now() + shift)
  const watched = intercepting('INSERT INTO subscription_logins', (statement) =>
    stalled(statement, Promise.resolve(), (values) => {
      const id = values.find((value) => typeof value === 'string' && value.startsWith('login-'))
      if (typeof id === 'string') requestId = id
    }),
  )
  let slowed = false
  const slow = new Proxy(watched, {
    get(target, key) {
      if (key === 'prepare')
        return (sql: string) => {
          const statement = target.prepare(sql)
          if (slowed || !sql.includes('update_subscription_login_exchange.sql')) return statement
          slowed = true
          // The write lands, but returns only once 20 of the claim's 30 seconds have passed.
          return stalled(
            statement,
            Promise.resolve().then(() => (shift += 20_000)),
            () => {},
          )
        }
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const request = { login: start.login, callbackUrl: callback.toString() }
  expect(await finishSubscriptionLogin({ ...call(), db: slow }, env, request)).toMatchObject({
    kind: 'oauth_subscription',
  })
  expect(sent).toHaveLength(1)
  for (const { at, claimedAt } of sent) expect(claimedAt + 30_000 - at).toBeGreaterThan(15_000)
})

it('registers the exchanged tokens when keeping them failed', async () => {
  const { start, callback } = await started()
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json(token))
    .mockResolvedValue(Response.json({ error: 'invalid_grant' }, { status: 400 }))
  const unkept = intercepting('UPDATE subscription_logins\nSET sealed_credential', () => {
    throw new Error('D1 unavailable')
  })
  const request = { login: start.login, callbackUrl: callback.toString() }
  expect(await finishSubscriptionLogin({ ...call(), db: unkept }, env, request)).toMatchObject({
    kind: 'oauth_subscription',
  })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('returns the registered credential when only forgetting the login afterwards failed', async () => {
  const { start, callback } = await started()
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json(token))
    .mockResolvedValue(Response.json({ error: 'invalid_grant' }, { status: 400 }))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const failing = (statement: D1PreparedStatement) =>
    new Proxy(statement, {
      get(target, key) {
        if (key === 'bind') return () => failing(statement)
        if (key === 'run' || key === 'first' || key === 'all')
          return async () => {
            throw new Error('D1 unavailable')
          }
        const value: unknown = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  const unkept = intercepting('UPDATE subscription_logins\nSET sealed_credential', failing)
  const unforgotten = new Proxy(unkept, {
    get(target, key) {
      if (key === 'prepare')
        return (sql: string) =>
          sql.trimStart().startsWith('DELETE FROM subscription_logins\nWHERE request_id = ? /*')
            ? failing(target.prepare(sql))
            : target.prepare(sql)
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const request = { login: start.login, callbackUrl: callback.toString() }
  const registered = await finishSubscriptionLogin({ ...call(), db: unforgotten }, env, request)
  expect(registered).toMatchObject({ kind: 'oauth_subscription' })
  expect(await finishSubscriptionLogin(call(), env, request)).toEqual(registered)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('asks to sign in again when the exchanged tokens could be neither kept nor registered', async () => {
  const { start, callback } = await started()
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(token))
  const unkept = intercepting('UPDATE subscription_logins\nSET sealed_credential', () => {
    throw new Error('D1 unavailable')
  })
  const broken = new Proxy(unkept, {
    get(target, key) {
      if (key === 'batch')
        return async () => {
          throw new Error('D1 unavailable')
        }
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const request = { login: start.login, callbackUrl: callback.toString() }
  await expect(finishSubscriptionLogin({ ...call(), db: broken }, env, request)).rejects.toThrow(
    'credential_login: sign_in_again',
  )
})

/** `statement`, passing its bound values to `bound` and returning its result once `gate` settles. */
function stalled(
  statement: D1PreparedStatement,
  gate: Promise<unknown>,
  bound: (values: unknown[]) => void,
): D1PreparedStatement {
  return new Proxy(statement, {
    get(target, key) {
      if (key === 'bind')
        return (...values: unknown[]) => {
          bound(values)
          return stalled(target.bind(...values), gate, bound)
        }
      const value: unknown = Reflect.get(target, key)
      if (typeof value !== 'function') return value
      if (key === 'first' || key === 'all' || key === 'run' || key === 'raw')
        return async (...args: unknown[]) => {
          const result: unknown = await Reflect.apply(value, target, args)
          await gate
          return result
        }
      return value.bind(target)
    },
  })
}

it('leaves the code and the claim to the finish that took over a stalled claim', async () => {
  const { start, callback } = await started()
  let answer: (response: Response) => void = () => {}
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(() => new Promise((resolve) => (answer = resolve)))
  let wake: () => void = () => {}
  const gate = new Promise<void>((resolve) => (wake = resolve))
  let requestId = ''
  const slow = intercepting('INSERT INTO subscription_logins', (statement) =>
    stalled(statement, gate, (values) => {
      const id = values.find((value) => typeof value === 'string' && value.startsWith('login-'))
      if (typeof id === 'string') requestId = id
    }),
  )
  const request = { login: start.login, callbackUrl: callback.toString() }
  const first = finishSubscriptionLogin({ ...call(), db: slow }, env, request)
  await vi.waitFor(async () => {
    expect(requestId).not.toBe('')
    expect(await findSubscriptionLogin(db, requestId)).toBeDefined()
  })
  const now = Date.now.bind(Date)
  vi.spyOn(Date, 'now').mockImplementation(() => now() + 31_000)
  const second = finishSubscriptionLogin(call(), env, request)
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
  const taken = await findSubscriptionLogin(db, requestId)
  wake()
  await expect(first).rejects.toThrow('credential_login: in_progress')
  expect((await findSubscriptionLogin(db, requestId))?.claimId).toBe(taken?.claimId)
  answer(Response.json(token))
  expect(await second).toMatchObject({ kind: 'oauth_subscription' })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('never exchanges again for a finish stalled after its exchange, before it kept the tokens', async () => {
  const { start, callback } = await started()
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(token))
  let wake: () => void = () => {}
  const gate = new Promise<void>((resolve) => (wake = resolve))
  let keeping = false
  const slow = intercepting('UPDATE subscription_logins\nSET sealed_credential', (statement) => {
    keeping = true
    return held(statement, gate)
  })
  const request = { login: start.login, callbackUrl: callback.toString() }
  const first = finishSubscriptionLogin({ ...call(), db: slow }, env, request)
  await vi.waitFor(() => expect(keeping).toBe(true))
  const now = Date.now.bind(Date)
  vi.spyOn(Date, 'now').mockImplementation(() => now() + 31_000)
  await expect(finishSubscriptionLogin(call(), env, request)).rejects.toThrow(
    'credential_login: sign_in_again',
  )
  expect(fetch).toHaveBeenCalledTimes(1)
  wake()
  const registered = await first
  expect(registered).toMatchObject({ kind: 'oauth_subscription' })
  expect(await finishSubscriptionLogin(call(), env, request)).toEqual(registered)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('registers the kept tokens when registration failed after the exchange', async () => {
  const { start, callback } = await started()
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(token))
  let failed = false
  const flaky = new Proxy(db, {
    get(target, key) {
      if (key === 'batch' && !failed)
        return async () => {
          failed = true
          throw new Error('D1 unavailable')
        }
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const request = { login: start.login, callbackUrl: callback.toString() }
  await expect(finishSubscriptionLogin({ ...call(), db: flaky }, env, request)).rejects.toThrow(
    'D1 unavailable',
  )
  const registered = await finishSubscriptionLogin(call(), env, request)
  expect(registered).toMatchObject({ provider: 'openai', kind: 'oauth_subscription' })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('registers nothing without the direct-use scope, an ID token, or a bearer token type', async () => {
  const before = (await listCredentials(call())).length
  for (const [change, category] of [
    [{ scope: 'openid offline_access' }, 'missing_scope'],
    [{ id_token: undefined }, 'invalid_token_response'],
    [{ token_type: 'mac' }, 'invalid_token_response'],
  ] as const) {
    const { start, callback } = await started()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ ...token, ...change }))
    await expect(
      finishSubscriptionLogin(call(), env, {
        login: start.login,
        callbackUrl: callback.toString(),
      }),
    ).rejects.toThrow(`credential_login: ${category}`)
  }
  expect(await listCredentials(call())).toHaveLength(before)
})

/** Sign in with an ID token built from the login's nonce, and read what was recorded. */
async function signIn(
  claims: (nonce: string) => Promise<string>,
  options: { reauthorizes?: string; clientId?: string | null } = {},
) {
  const { start, callback, nonce } = await started(options)
  const fetch = provider({ ...token, id_token: await claims(nonce) })
  const registered = await finishSubscriptionLogin(call(), env, {
    login: start.login,
    callbackUrl: callback.toString(),
  })
  const [target, init] = fetch.mock.calls[0] ?? []
  if (!target) throw new Error('Missing token request')
  const exchanged = new URLSearchParams(await new Request(target, init).text())
  vi.restoreAllMocks()
  return {
    registered,
    clientId: exchanged.get('client_id'),
    account: await subscriptionAccount(db, registered.credentialId),
  }
}

it('records the verified account a subscription signed in as, without its identifiers', async () => {
  const accountOf = async (sub: string, workspace: string) =>
    (await signIn((nonce) => idToken({ sub, workspace, nonce }))).account
  const first = await accountOf('user-1', 'workspace-1')
  expect(first).toEqual({
    clientId: 'issued-client',
    accountRef: expect.stringMatching(/^[0-9a-f]{64}$/),
  })
  expect(await accountOf('user-1', 'workspace-1')).toEqual(first)
  expect((await accountOf('user-1', 'workspace-2'))?.accountRef).not.toBe(first?.accountRef)
  expect((await accountOf('user-2', 'workspace-1'))?.accountRef).not.toBe(first?.accountRef)
})

it('records no account for an ID token it cannot verify or that names no workspace', async () => {
  const other = await generateKeyPair('RS256')
  const sub = 'user-1'
  const workspace = 'workspace-1'
  const unverifiable: ((nonce: string) => Promise<string>)[] = [
    async () => token.id_token,
    (nonce) => idToken({ sub, nonce }),
    (nonce) => idToken({ sub, workspace, nonce }, other.privateKey),
    () => idToken({ sub, workspace, nonce: 'another-login' }),
    (nonce) => idToken({ sub, workspace, nonce, audience: 'another-client' }),
    (nonce) => idToken({ sub, workspace, nonce, issuer: 'https://auth.example.com' }),
    (nonce) => idToken({ sub, workspace, nonce, expiresIn: '-1m' }),
  ]
  for (const claims of unverifiable) {
    const { registered, account } = await signIn(claims)
    // The subscription is registered all the same; signing in again moves no agent onto it.
    expect(registered.kind).toBe('oauth_subscription')
    expect(account).toEqual({ clientId: 'issued-client', accountRef: null })
  }
})

it('signs in again with the client issued to the credential', async () => {
  const sub = 'user-again'
  const workspace = 'workspace-again'
  const first = await signIn((nonce) => idToken({ sub, workspace, nonce }))
  const { url } = await started({ reauthorizes: first.registered.credentialId })
  expect(url.searchParams.get('client_id')).toBe('issued-client')
  expect(url.searchParams.has('agent_name_hint')).toBe(false)
  // The callback of a sign-in again may leave the client out.
  const again = await signIn((nonce) => idToken({ sub, workspace, nonce }), {
    reauthorizes: first.registered.credentialId,
    clientId: null,
  })
  expect(again.clientId).toBe('issued-client')
  expect(again.account).toEqual(first.account)
  // A credential with no recorded client signs in for the first time.
  const fresh = await started({ reauthorizes: uuidv7() })
  expect(fresh.url.searchParams.get('client_id')).toBe('dynamic_agent_client')
})

it('refuses a sign-in again whose callback names another client', async () => {
  const first = await signIn((nonce) => idToken({ sub: 'user-3', workspace: 'w', nonce }))
  const { start, callback } = await started({
    reauthorizes: first.registered.credentialId,
    clientId: 'another-client',
  })
  const fetch = provider(token)
  await expect(
    finishSubscriptionLogin(call(), env, { login: start.login, callbackUrl: callback.toString() }),
  ).rejects.toThrow('credential_login: client_mismatch')
  expect(fetch).not.toHaveBeenCalled()
})

it('records the account of tokens kept across a failed registration', async () => {
  const { start, callback, nonce } = await started()
  provider({ ...token, id_token: await idToken({ sub: 'user-kept', workspace: 'w', nonce }) })
  let failed = false
  const flaky = new Proxy(db, {
    get(target, key) {
      if (key === 'batch' && !failed)
        return async () => {
          failed = true
          throw new Error('D1 unavailable')
        }
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const request = { login: start.login, callbackUrl: callback.toString() }
  await expect(finishSubscriptionLogin({ ...call(), db: flaky }, env, request)).rejects.toThrow(
    'D1 unavailable',
  )
  const registered = await finishSubscriptionLogin(call(), env, request)
  expect((await subscriptionAccount(db, registered.credentialId))?.accountRef).toMatch(
    /^[0-9a-f]{64}$/,
  )
})

it('asks to sign in again when a registration ran but its credential is gone', async () => {
  const requestId = `login-${crypto.randomUUID()}`
  await runBatch(db, [
    auditStatement(db, {
      opId: `credential.put:${requestId}`,
      at: Date.now(),
      source: 'operator',
      action: 'credential.put',
      targetKind: 'system',
      targetId: uuidv7(),
      detail: {},
    }),
  ])
  await expect(registeredCredential(call(), requestId)).rejects.toThrow(
    'credential_login: sign_in_again',
  )
})

it('keeps its failure categories through the RPC boundary', async () => {
  const start = await exports.default.startSubscriptionLogin('openai')
  expect(start.authorizationUrl).toMatch(/^https:\/\/auth\.openai\.com\//)
  await expect(
    Promise.resolve(exports.default.startSubscriptionLogin('openai', 'not-a-credential')),
  ).rejects.toThrow('Invalid credential operation')
  await expect(credentialRpc(() => startSubscriptionLogin(call(), env, 'xai'))).rejects.toThrow(
    'credential_login: unsupported_provider',
  )
  await expect(
    credentialRpc(() =>
      finishSubscriptionLogin(call(), env, { login: start.login, callbackUrl: 'not a url' }),
    ),
  ).rejects.toThrow('credential_login: invalid_url')
})
