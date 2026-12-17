/** Settings sign-in for Pi subscriptions other than ChatGPT. @module */
import { env } from 'cloudflare:workers'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { managementDb } from '../control-plane/db.ts'
import { createAgentModels } from '../control-plane/models.ts'
import { decryptCredential } from './encryption.ts'
import { listCredentials, revokeCredential } from './management.service.ts'
import { finishSubscriptionLogin, startSubscriptionLogin } from './subscription-login.ts'
import { findProviderCredential } from './vault.repository.ts'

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

it('sends Anthropic through the copy-code redirect and registers the tokens once', async () => {
  await clear('anthropic')
  const start = await startSubscriptionLogin(call(), env, 'anthropic')
  expect(start.provider).toBe('anthropic')
  expect(start.mode).toBe('redirect')
  const url = new URL(start.authorizationUrl)
  expect(url.origin).toBe('https://claude.ai')
  expect(url.searchParams.get('redirect_uri')).toBe(
    'https://platform.claude.com/oauth/code/callback',
  )
  const state = url.searchParams.get('state') ?? ''
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({
      access_token: 'anthropic-access-token',
      refresh_token: 'anthropic-refresh-token',
      expires_in: 3600,
    }),
  )
  const registered = await finishSubscriptionLogin(call(), env, {
    login: start.login,
    callbackUrl: `anthropic-code#${state}`,
  })
  expect(registered).toMatchObject({ provider: 'anthropic', kind: 'oauth_subscription' })
  expect(fetch).toHaveBeenCalledOnce()
  const again = await finishSubscriptionLogin(call(), env, {
    login: start.login,
    callbackUrl: `anthropic-code#${state}`,
  })
  expect(again.credentialId).toBe(registered.credentialId)
})

it('keeps an xAI device login pending until the provider issues tokens', async () => {
  await clear('xai')
  let polls = 0
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.endsWith('/device/code'))
      return Response.json({
        device_code: 'device-code-value',
        user_code: 'ABCD-EFGH',
        verification_uri: 'https://auth.x.ai/oauth2/device',
        expires_in: 600,
        interval: 5,
      })
    polls += 1
    if (polls === 1) return Response.json({ error: 'authorization_pending' }, { status: 400 })
    return Response.json({
      access_token: 'xai-access-token',
      refresh_token: 'xai-refresh-token',
      expires_in: 3600,
    })
  })
  const start = await startSubscriptionLogin(call(), env, 'xai')
  expect(start.mode).toBe('device')
  expect(start.userCode).toBe('ABCD-EFGH')
  expect(start.authorizationUrl).toBe('https://auth.x.ai/oauth2/device')
  await expect(
    finishSubscriptionLogin(call(), env, { login: start.login, callbackUrl: '' }),
  ).rejects.toThrow('credential_login: pending')
  const registered = await finishSubscriptionLogin(call(), env, {
    login: start.login,
    callbackUrl: '',
  })
  expect(registered).toMatchObject({ provider: 'xai', kind: 'oauth_subscription' })
})

it('keeps a GitHub Copilot poll pending when authorization_pending arrives as HTTP 200', async () => {
  await clear('github-copilot')
  let polls = 0
  const policyBodies: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.endsWith('/login/device/code'))
      return Response.json({
        device_code: 'github-device-code',
        user_code: 'ABCD-1234',
        verification_uri: 'https://github.com/login/device',
        expires_in: 600,
      })
    if (url.endsWith('/login/oauth/access_token')) {
      polls += 1
      if (polls === 1) return Response.json({ error: 'authorization_pending' })
      return Response.json({ access_token: 'github-access-token' })
    }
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
          {
            id: 'copilot-decider',
            model_picker_enabled: false,
            capabilities: { type: 'decisions', supports: {} },
            policy: { state: 'enabled' },
          },
        ],
      })
    if (url.endsWith('/models/claude-fable-5.2/policy')) {
      policyBodies.push(typeof init?.body === 'string' ? init.body : '')
      return Response.json({ state: 'enabled' })
    }
    return Response.json({ error: 'unexpected' }, { status: 500 })
  })
  const start = await startSubscriptionLogin(call(), env, 'github-copilot')
  expect(start.mode).toBe('device')
  expect(start.userCode).toBe('ABCD-1234')
  await expect(
    finishSubscriptionLogin(call(), env, { login: start.login, callbackUrl: '' }),
  ).rejects.toThrow('credential_login: pending')
  const registered = await finishSubscriptionLogin(call(), env, {
    login: start.login,
    callbackUrl: '',
  })
  expect(registered).toMatchObject({ provider: 'github-copilot', kind: 'oauth_subscription' })
  expect(polls).toBe(2)
  expect(policyBodies).toEqual([JSON.stringify({ state: 'enabled' })])
  const row = await findProviderCredential(db, 'github-copilot')
  if (!row?.ciphertext || !row.iv || !row.wrappedDek || !row.wrapIv)
    throw new Error('stored GitHub credential is missing')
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
  if (typeof parsed !== 'object' || parsed === null) throw new Error('stored GitHub credential')
  expect(parsed).toMatchObject({
    access: 'copilot-session-token',
    refresh: 'github-access-token',
    availableModelIds: ['claude-haiku-4.5', 'claude-fable-5.2'],
    availableClassifierModelIds: ['copilot-decider'],
  })
})

it('requires a redirect login code to include the pending state', async () => {
  await clear('anthropic')
  const start = await startSubscriptionLogin(call(), env, 'anthropic')
  const state = new URL(start.authorizationUrl).searchParams.get('state') ?? ''
  await expect(
    finishSubscriptionLogin(call(), env, { login: start.login, callbackUrl: 'anthropic-code' }),
  ).rejects.toThrow('credential_login: state_mismatch')
  await expect(
    finishSubscriptionLogin(call(), env, {
      login: start.login,
      callbackUrl: 'anthropic-code#other-state',
    }),
  ).rejects.toThrow('credential_login: state_mismatch')
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({
      access_token: 'anthropic-access-token',
      refresh_token: 'anthropic-refresh-token',
      expires_in: 3600,
    }),
  )
  const registered = await finishSubscriptionLogin(call(), env, {
    login: start.login,
    callbackUrl: `anthropic-code#${state}`,
  })
  expect(registered).toMatchObject({ provider: 'anthropic', kind: 'oauth_subscription' })
})

it('refuses a provider that has no Pi subscription login', async () => {
  await expect(startSubscriptionLogin(call(), env, 'groq')).rejects.toThrow(
    'credential_login: unsupported_provider',
  )
})

it('requires a Google desktop client before starting AI Ultra', async () => {
  await expect(startSubscriptionLogin(call(), env, 'google-ai-ultra')).rejects.toThrow(
    'credential_login: missing_client',
  )
})
