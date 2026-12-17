/** Settings sign-in stays in the Worker only for Google AI Ultra. @module */
import { env } from 'cloudflare:workers'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { managementDb } from '../control-plane/db.ts'
import { createAgentModels } from '../control-plane/models.ts'
import { listCredentials, revokeCredential } from './management.service.ts'
import { finishSubscriptionLogin, startSubscriptionLogin } from './subscription-login.ts'

const db = managementDb(env.MANAGEMENT_DB)
const quota = 'https://www.googleapis.com/auth/generative-language.peruserquota'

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

it('sends Pi subscriptions other than ChatGPT and Google AI Ultra to the CLI', async () => {
  await expect(startSubscriptionLogin(call(), env, 'anthropic')).rejects.toThrow(
    'credential_login: use_cli',
  )
  await expect(startSubscriptionLogin(call(), env, 'github-copilot')).rejects.toThrow(
    'credential_login: use_cli',
  )
  await expect(startSubscriptionLogin(call(), env, 'openrouter')).rejects.toThrow(
    'credential_login: use_cli',
  )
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

it('requires the pasted Google redirect to include the pending state', async () => {
  await clear('google-ai-ultra')
  const start = await startSubscriptionLogin(call(), env, 'google-ai-ultra', {
    clientId: 'desktop-client',
    clientSecret: 'desktop-secret',
  })
  expect(start.mode).toBe('redirect')
  const state = new URL(start.authorizationUrl).searchParams.get('state') ?? ''
  expect(new URL(start.authorizationUrl).searchParams.get('client_id')).toBe('desktop-client')
  await expect(
    finishSubscriptionLogin(call(), env, {
      login: start.login,
      callbackUrl: 'http://127.0.0.1:1455/oauth2callback?code=google-code',
    }),
  ).rejects.toThrow('credential_login: state_mismatch')
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({
      access_token: 'google-access-token',
      refresh_token: 'google-refresh-token',
      expires_in: 3600,
      scope: `openid ${quota}`,
    }),
  )
  const registered = await finishSubscriptionLogin(call(), env, {
    login: start.login,
    callbackUrl: `http://127.0.0.1:1455/oauth2callback?code=google-code&state=${state}`,
  })
  expect(registered).toMatchObject({ provider: 'google-ai-ultra', kind: 'oauth_subscription' })
})
