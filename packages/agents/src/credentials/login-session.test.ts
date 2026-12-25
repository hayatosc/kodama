/** Web sign-in keeps Pi's login running in a Durable Object. @module */
import { env } from 'cloudflare:workers'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { managementDb } from '../control-plane/db.ts'
import { createAgentModels } from '../control-plane/models.ts'
import { isRecord } from '../lib/record.ts'
import { decryptCredential } from './encryption.ts'
import { SEAL_INFO, seal } from './login-seal.ts'
import { listCredentials, revokeCredential } from './management.service.ts'
import { finishSubscriptionLogin, startSubscriptionLogin } from './subscription-login.ts'
import { findProviderCredential } from './vault.repository.ts'
import type { SubscriptionLoginStart } from '../protocol.ts'

const db = managementDb(env.MANAGEMENT_DB)

function call(now = Date.now()) {
  return { db, env, models: createAgentModels(), now, source: 'operator' as const }
}

afterEach(() => vi.restoreAllMocks())

async function clear(provider: string) {
  const current = (await listCredentials(call())).find(
    (credential) => credential.provider === provider && credential.status !== 'revoked',
  )
  if (current) await revokeCredential(call(), current.credentialId)
}

function isLogin(value: unknown): value is SubscriptionLoginStart {
  return typeof value === 'object' && value !== null && 'mode' in value && 'login' in value
}

it('signs in to Anthropic in Settings by pasting the code, without a method choice', async () => {
  await clear('anthropic')
  const start = await startSubscriptionLogin(call(), env, 'anthropic')
  expect(start.mode).toBe('redirect')
  expect(start.prompt?.type).toBe('manual_code')
  expect(new URL(start.authorizationUrl).origin).toBe('https://claude.ai')
  const state = new URL(start.authorizationUrl).searchParams.get('state') ?? ''
  const original = globalThis.fetch
  globalThis.fetch = async () => {
    await new Promise((resolve) => setTimeout(resolve, 200))
    return Response.json({
      access_token: 'anthropic-access-token',
      refresh_token: 'anthropic-refresh-token',
      expires_in: 3600,
    })
  }
  try {
    const registered = await finishSubscriptionLogin(call(), env, {
      login: start.login,
      callbackUrl: `anthropic-code#${state}`,
    })
    if (isLogin(registered)) throw new Error('Anthropic login did not finish')
    expect(registered).toMatchObject({ provider: 'anthropic', kind: 'oauth_subscription' })
  } finally {
    globalThis.fetch = original
  }
})

it('waits for the credential while Pi reports that it is exchanging the code', async () => {
  await clear('anthropic')
  const start = await startSubscriptionLogin(call(), env, 'anthropic')
  const state = new URL(start.authorizationUrl).searchParams.get('state') ?? ''
  const original = globalThis.fetch
  globalThis.fetch = async () => {
    await new Promise((resolve) => setTimeout(resolve, 200))
    return Response.json({
      access_token: 'anthropic-access-token',
      refresh_token: 'anthropic-refresh-token',
      expires_in: 3600,
    })
  }
  try {
    await expect(
      finishSubscriptionLogin(call(), env, {
        login: start.login,
        callbackUrl: `anthropic-code#${state}`,
      }),
    ).resolves.toMatchObject({ provider: 'anthropic', kind: 'oauth_subscription' })
  } finally {
    globalThis.fetch = original
  }
})

it('opens OpenAI Codex on the device code, without a method choice', async () => {
  await clear('openai-codex')
  const original = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.endsWith('/deviceauth/usercode'))
      return Response.json({
        device_auth_id: 'codex-device',
        user_code: 'CODE-1234',
        interval: 5,
      })
    return new Response('', { status: 403 })
  }
  try {
    const start = await startSubscriptionLogin(call(), env, 'openai-codex')
    expect(start.mode).toBe('device')
    expect(start.prompt).toBeUndefined()
    expect(start.userCode).toBe('CODE-1234')
    expect(start.authorizationUrl).toBe('https://auth.openai.com/codex/device')
  } finally {
    globalThis.fetch = original
  }
})

it('keeps an xAI device login pending in the browser until Pi receives tokens', async () => {
  await clear('xai')
  let polls = 0
  const original = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.endsWith('/device/code'))
      return Response.json({
        device_code: 'device-code-value',
        user_code: 'ABCD-EFGH',
        verification_uri: 'https://auth.x.ai/oauth2/device',
        expires_in: 60,
        interval: 1,
      })
    polls += 1
    if (polls === 1) return Response.json({ error: 'authorization_pending' }, { status: 400 })
    return Response.json({
      access_token: 'xai-access-token',
      refresh_token: 'xai-refresh-token',
      expires_in: 3600,
    })
  }
  try {
    const start = await startSubscriptionLogin(call(), env, 'xai')
    expect(start.mode).toBe('device')
    expect(start.userCode).toBe('ABCD-EFGH')
    expect(start.authorizationUrl).toBe('https://auth.x.ai/oauth2/device')
    await expect(
      finishSubscriptionLogin(call(), env, { login: start.login, callbackUrl: 'device' }),
    ).rejects.toThrow('credential_login: pending')
    let registered: unknown
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        registered = await finishSubscriptionLogin(call(), env, {
          login: start.login,
          callbackUrl: 'device',
        })
        break
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('credential_login: pending'))
          throw error
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
    if (isLogin(registered) || registered === undefined) throw new Error('xAI login did not finish')
    expect(registered).toMatchObject({ provider: 'xai', kind: 'oauth_subscription' })
  } finally {
    globalThis.fetch = original
  }
})

it.each([
  ['access_denied', 'authorization_rejected'],
  ['expired_token', 'expired'],
])('says why GitHub ended the sign-in (%s)', async (reason, category) => {
  await clear('github-copilot')
  const original = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    return Response.json(
      url.endsWith('/device/code')
        ? {
            device_code: 'github-device-code',
            user_code: 'GHUB-1234',
            verification_uri: 'https://github.com/login/device',
            expires_in: 60,
            interval: 1,
          }
        : { error: reason },
    )
  }
  try {
    const { login } = await startSubscriptionLogin(call(), env, 'github-copilot')
    await finishSubscriptionLogin(call(), env, { login, callbackUrl: '' })
    await expect
      .poll(
        () =>
          finishSubscriptionLogin(call(), env, { login, callbackUrl: 'device' }).catch(
            (error: unknown) => (error instanceof Error ? error.message : error),
          ),
        { timeout: 20_000 },
      )
      .toBe(`credential_login: ${category}`)
  } finally {
    globalThis.fetch = original
  }
})

it('names a malformed GitHub Enterprise domain', async () => {
  await clear('github-copilot')
  const { login } = await startSubscriptionLogin(call(), env, 'github-copilot')
  await expect(
    finishSubscriptionLogin(call(), env, { login, callbackUrl: 'not a domain' }),
  ).rejects.toThrow('credential_login: invalid_domain')
})

it('signs in to OpenRouter from the pasted redirect', async () => {
  await clear('openrouter')
  const start = await startSubscriptionLogin(call(), env, 'openrouter')
  expect(start).toMatchObject({ mode: 'redirect', prompt: { type: 'manual_code' } })
  const redirect = new URL(new URL(start.authorizationUrl).searchParams.get('callback_url') ?? '')
  expect(redirect.hostname).toBe('127.0.0.1')
  redirect.searchParams.set('code', 'openrouter-code')
  const original = globalThis.fetch
  globalThis.fetch = async () => {
    await new Promise((resolve) => setTimeout(resolve, 200))
    return Response.json({ key: 'openrouter-api-key' })
  }
  try {
    await expect(
      finishSubscriptionLogin(call(), env, { login: start.login, callbackUrl: redirect.href }),
    ).resolves.toMatchObject({ provider: 'openrouter', kind: 'oauth_subscription' })
  } finally {
    globalThis.fetch = original
  }
})

it.each([
  ['', 'github.com'],
  ['company.ghe.com', 'company.ghe.com'],
])('signs in to GitHub Copilot after the domain answer "%s"', async (answer, domain) => {
  await clear('github-copilot')
  let authorized = false
  const original = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.href === `https://${domain}/login/device/code`) {
      await new Promise((resolve) => setTimeout(resolve, 200))
      return Response.json({
        device_code: 'copilot-device',
        user_code: 'COPI-1234',
        verification_uri: `https://${domain}/login/device`,
        expires_in: 60,
        interval: 1,
      })
    }
    if (url.href === `https://${domain}/login/oauth/access_token`)
      return Response.json(
        authorized ? { access_token: 'github-token' } : { error: 'authorization_pending' },
      )
    if (url.pathname === '/copilot_internal/v2/token')
      return Response.json({
        token: 'copilot-access-token',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      })
    if (url.pathname === '/models') return Response.json({ data: [] })
    return new Response('', { status: 404 })
  }
  try {
    const start = await startSubscriptionLogin(call(), env, 'github-copilot')
    expect(start).toMatchObject({ mode: 'prompt', prompt: { type: 'text' } })
    const step = await finishSubscriptionLogin(call(), env, {
      login: start.login,
      callbackUrl: answer,
    })
    if (!isLogin(step)) throw new Error('GitHub Copilot login skipped the device code')
    expect(step).toMatchObject({
      mode: 'device',
      userCode: 'COPI-1234',
      authorizationUrl: `https://${domain}/login/device`,
    })
    expect(step.prompt).toBeUndefined()
    const check = () =>
      finishSubscriptionLogin(call(), env, { login: step.login, callbackUrl: 'device' })
    await expect(check()).rejects.toThrow('credential_login: pending')
    authorized = true
    await vi.waitFor(
      async () =>
        expect(await check()).toMatchObject({
          provider: 'github-copilot',
          kind: 'oauth_subscription',
        }),
      { timeout: 10_000, interval: 200 },
    )
  } finally {
    globalThis.fetch = original
  }
})

it('refuses a provider that has no Pi subscription login', async () => {
  await expect(startSubscriptionLogin(call(), env, 'groq')).rejects.toThrow(
    'credential_login: unsupported_provider',
  )
})

async function storedSecret(provider: string): Promise<Record<string, unknown>> {
  const row = await findProviderCredential(db, provider)
  if (!row?.ciphertext || !row.iv || !row.wrappedDek || !row.wrapIv)
    throw new Error('stored credential is missing')
  const parsed: unknown = JSON.parse(
    await decryptCredential(
      {
        credentialId: row.credentialId,
        kind: row.kind,
        provider: row.provider,
        revision: row.revision,
      },
      {
        ciphertext: row.ciphertext,
        iv: row.iv,
        wrappedDek: row.wrappedDek,
        wrapIv: row.wrapIv,
      },
      env.CREDENTIAL_KEK_V1,
    ),
  )
  if (!isRecord(parsed)) throw new Error('stored credential')
  return parsed
}

function unsignedJwt(payload: Record<string, unknown>): string {
  const part = (value: Record<string, unknown>) =>
    btoa(JSON.stringify(value)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  return `${part({ alg: 'none' })}.${part(payload)}.sig`
}

it('stores a Google AI Ultra credential with the operator client after Pi exchanges the paste', async () => {
  await clear('google-ai-ultra')
  const clientId = 'desktop-client'
  const clientSecret = 'desktop-secret'
  const original = globalThis.fetch
  globalThis.fetch = async () =>
    Response.json({
      access_token: 'google-access-token',
      refresh_token: 'google-refresh-token',
      expires_in: 3600,
      scope:
        'openid email profile https://www.googleapis.com/auth/generative-language.peruserquota',
      id_token: 'placeholder',
    })
  try {
    const start = await startSubscriptionLogin(call(), env, 'google-ai-ultra', {
      clientId,
      clientSecret,
    })
    if (start.mode === 'prompt') throw new Error('Google login stopped on a choice')
    expect(start.prompt?.type).toBe('manual_code')
    const authorize = new URL(start.authorizationUrl)
    const state = authorize.searchParams.get('state') ?? ''
    const nonce = authorize.searchParams.get('nonce') ?? ''
    globalThis.fetch = async () =>
      Response.json({
        access_token: 'google-access-token',
        refresh_token: 'google-refresh-token',
        expires_in: 3600,
        scope:
          'openid email profile https://www.googleapis.com/auth/generative-language.peruserquota',
        id_token: unsignedJwt({
          iss: 'https://accounts.google.com',
          aud: clientId,
          nonce,
          exp: Math.floor(Date.now() / 1000) + 3600,
        }),
      })
    const registered = await finishSubscriptionLogin(call(), env, {
      login: start.login,
      callbackUrl: `http://127.0.0.1:1455/oauth2callback?code=google-code&state=${state}`,
    })
    if (isLogin(registered)) throw new Error('Google login did not finish')
    expect(registered).toMatchObject({ provider: 'google-ai-ultra', kind: 'oauth_subscription' })
    const secret = await storedSecret('google-ai-ultra')
    expect(secret.clientId).toBe(clientId)
    expect(secret.clientSecret).toBe(clientSecret)
    expect(isRecord(secret.dpopKey)).toBe(true)
  } finally {
    globalThis.fetch = original
  }
})

it('stores a Radius device login with the operator gateway and skips the browser method', async () => {
  await clear('radius')
  const original = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.endsWith('/v1/oauth/device'))
      return Response.json({
        device_code: 'radius-device-code',
        user_code: 'RADIUS-1',
        verification_uri: 'https://gateway.example/device',
        expires_in: 60,
        interval: 1,
      })
    return Response.json({
      access_token: 'radius-access-token',
      refresh_token: 'radius-refresh-token',
      expires_in: 3600,
    })
  }
  try {
    const start = await startSubscriptionLogin(call(), env, 'radius', {
      gateway: 'https://gateway.example',
    })
    expect(start.prompt).toBeUndefined()
    expect(start.mode).toBe('device')
    expect(start.userCode).toBe('RADIUS-1')
    let registered: unknown
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        registered = await finishSubscriptionLogin(call(), env, {
          login: start.login,
          callbackUrl: 'device',
        })
        break
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('credential_login: pending'))
          throw error
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
    if (isLogin(registered) || registered === undefined)
      throw new Error('Radius login did not finish')
    expect(registered).toMatchObject({ provider: 'radius', kind: 'oauth_subscription' })
    expect((await storedSecret('radius')).gateway).toBe('https://gateway.example')
  } finally {
    globalThis.fetch = original
  }
})

it('stores the default Radius gateway when the operator leaves it blank', async () => {
  await clear('radius')
  const original = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url === 'https://radius.pi.dev/v1/oauth/device')
      return Response.json({
        device_code: 'radius-device-code',
        user_code: 'RADIUS-1',
        verification_uri: 'https://radius.pi.dev/device',
        expires_in: 60,
        interval: 1,
      })
    if (url === 'https://radius.pi.dev/v1/oauth/token')
      return Response.json({
        access_token: 'radius-access-token',
        refresh_token: 'radius-refresh-token',
        expires_in: 3600,
      })
    return new Response('unexpected', { status: 404 })
  }
  try {
    const start = await startSubscriptionLogin(call(), env, 'radius')
    expect(start.mode).toBe('device')
    let registered: unknown
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        registered = await finishSubscriptionLogin(call(), env, {
          login: start.login,
          callbackUrl: 'device',
        })
        break
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('credential_login: pending'))
          throw error
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
    if (isLogin(registered) || registered === undefined)
      throw new Error('Radius login did not finish')
    expect((await storedSecret('radius')).gateway).toBe('https://radius.pi.dev')
  } finally {
    globalThis.fetch = original
  }
})

it('rejects a login answer after its Agent object was recreated', async () => {
  const login = await seal(
    JSON.stringify({ kind: 'pi', loginId: crypto.randomUUID() }),
    SEAL_INFO,
    env.CREDENTIAL_KEK_V1,
  )
  await expect(
    finishSubscriptionLogin(call(), env, { login, callbackUrl: 'device' }),
  ).rejects.toThrow('credential_login: invalid_login')
})

it('requires a Google desktop client before starting AI Ultra', async () => {
  await expect(startSubscriptionLogin(call(), env, 'google-ai-ultra')).rejects.toThrow(
    'credential_login: missing_client',
  )
})
