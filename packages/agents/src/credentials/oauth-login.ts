/**
 * Settings sign-in for every Pi 1.10.0 subscription except ChatGPT, which keeps its own flow.
 * Device-code providers return a code to enter on the provider's site. Redirect providers ask for
 * the URL or code the browser was left with, because a Worker cannot listen on a loopback port.
 * The single-use code is claimed in `subscription_logins` the same way ChatGPT's is.
 *
 * @module
 */
import type { OAuthCredential } from '@earendil-works/pi-ai'
import * as v from 'valibot'
import type { ManagementCall } from '../control-plane/workflows/agents.service.ts'
import { isRecord } from '../lib/record.ts'
import type { AgentEnv } from '../env.ts'
import type { CredentialMetadata, SubscriptionLoginStart } from '../protocol.ts'
import {
  ExpectedCredentialIdSchema,
  putCredential,
  registeredCredential,
} from './management.service.ts'
import { SEAL_INFO, randomValue, seal, unseal } from './login-seal.ts'
import { createDpopKey, githubCopilotModels, googleDpopProof } from './oauth-refresh.ts'
import { isOAuthProvider, OAUTH_FLOWS } from './provider-catalog.ts'
import {
  abandonSubscriptionLogin,
  claimSubscriptionLogin,
  findSubscriptionLogin,
  forgetExpiredSubscriptionLogins,
  forgetSubscriptionLogin,
  keepSubscriptionCredential,
  markSubscriptionCodePosted,
  releaseRefusedSubscriptionLogin,
  startSubscriptionExchange,
} from './subscription-login.repository.ts'

const LOGIN_TTL_MS = 15 * 60_000
const KEEP_MS = 60 * 60_000
const CLAIM_MS = 30_000
const REQUEST_MS = 15_000
const ANTHROPIC_CLIENT_ID = atob('OWQxYzI1MGEtZTYxYi00NGQ5LTg4ZWQtNTk0NGQxOTYyZjVl')
const ANTHROPIC_SCOPES =
  'org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload'
const CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'
const GITHUB_CLIENT_ID = atob('SXYxLmI1MDdhMDhjODdlY2ZlOTg=')
const KIMI_CLIENT_ID = '17e5f671-d194-4dfb-9706-5516cb48c098'
const META_CLIENT_ID = '1031625952748946'
const XAI_CLIENT_ID = 'b1a00492-073a-47ea-816f-4c329264a828'
const XAI_SCOPE = 'openid profile email offline_access grok-cli:access api:access'
const RADIUS_CLIENT_ID = 'pi-gateway'
const GOOGLE_SCOPE =
  'openid email profile https://www.googleapis.com/auth/generative-language.peruserquota'
const OPENROUTER_REDIRECT = 'http://127.0.0.1:1455/openrouter/callback'
const GOOGLE_REDIRECT = 'http://127.0.0.1:1455/oauth2callback'
const ANTHROPIC_REDIRECT = 'https://platform.claude.com/oauth/code/callback'

/** Extra fields the settings form collects for providers whose login needs them. */
export interface SubscriptionLoginOptions {
  clientId?: string
  clientSecret?: string
  enterpriseDomain?: string
  gateway?: string
}

const dpopSchema = v.object({
  kty: v.string(),
  crv: v.string(),
  x: v.string(),
  y: v.string(),
  d: v.string(),
})

const pendingSchema = v.object({
  kind: v.literal('oauth'),
  provider: v.string(),
  requestId: v.string(),
  flow: v.picklist(['redirect', 'device', 'client']),
  expiresAt: v.number(),
  deviceCode: v.optional(v.string()),
  userCode: v.optional(v.string()),
  verifier: v.optional(v.string()),
  state: v.optional(v.string()),
  redirectUri: v.optional(v.string()),
  nonce: v.optional(v.string()),
  clientId: v.optional(v.string()),
  clientSecret: v.optional(v.string()),
  enterpriseDomain: v.optional(v.string()),
  gateway: v.optional(v.string()),
  dpopKey: v.optional(dpopSchema),
})

type Pending = v.InferOutput<typeof pendingSchema>

type Outcome =
  | { status: 'pending' }
  | { status: 'complete'; credential: OAuthCredential }
  | { status: 'refused'; category: string }
  | { status: 'spent'; category: string }

function failed(category: string): Error {
  return new Error(`credential_login: ${category}`)
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password) return undefined
    return url.toString()
  } catch {
    return undefined
  }
}

function hostname(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  try {
    const url = trimmed.includes('://') ? new URL(trimmed) : new URL(`https://${trimmed}`)
    if (url.protocol !== 'https:' || !url.hostname) throw failed('invalid_url')
    return url.hostname
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('credential_login:')) throw error
    throw failed('invalid_url')
  }
}

async function challenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64url(new Uint8Array(digest))
}

async function readJson(response: Response): Promise<Record<string, unknown> | undefined> {
  try {
    const parsed: unknown = await response.json()
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

async function request(
  url: string,
  init: RequestInit,
): Promise<{ status: number; json: Record<string, unknown> | undefined }> {
  let response: Response
  try {
    response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_MS),
      redirect: 'manual',
    })
  } catch {
    throw failed('network')
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel()
    throw failed('invalid_token_response')
  }
  return { status: response.status, json: await readJson(response) }
}

function codeOf(body: Record<string, unknown> | undefined): string | undefined {
  const error = body?.error
  if (typeof error === 'string') return error
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
  )
    return error.code
  return undefined
}

function tokens(
  json: Record<string, unknown> | undefined,
  now: number,
  marginMs = 0,
): { access: string; refresh: string; expires: number } | undefined {
  const access = json?.access_token
  const refresh = json?.refresh_token
  const expiresIn = json?.expires_in
  if (typeof access !== 'string' || access.trim().length < 8) return undefined
  if (typeof refresh !== 'string' || refresh.trim().length < 8) return undefined
  if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0)
    return undefined
  return { access, refresh, expires: now + expiresIn * 1000 - marginMs }
}

function deviceResult(
  status: number,
  json: Record<string, unknown> | undefined,
  now: number,
): Outcome {
  // Tokens first, then the error code. GitHub sends authorization_pending, slow_down,
  // access_denied, and expired_token as HTTP 200 with an error field and no tokens.
  if (status === 200) {
    const token = tokens(json, now)
    if (token) return { status: 'complete', credential: { type: 'oauth', ...token } }
  }
  const code = codeOf(json)
  if (
    code === 'authorization_pending' ||
    code === 'slow_down' ||
    code === 'deviceauth_authorization_pending'
  )
    return { status: 'pending' }
  if (code === 'access_denied' || code === 'authorization_denied' || code === 'expired_token')
    return {
      status: 'spent',
      category: code === 'access_denied' ? 'authorization_rejected' : 'expired',
    }
  if (status === 200) return { status: 'spent', category: 'invalid_token_response' }
  if (status >= 400 && status < 500) return { status: 'refused', category: 'token_rejected' }
  return { status: 'spent', category: 'network' }
}

function pastedCode(input: string, pending: Pending): { code: string; state?: string } {
  const value = input.trim()
  if (!value) throw failed('missing_code')
  try {
    const url = new URL(value)
    const code = url.searchParams.get('code') ?? undefined
    const state = url.searchParams.get('state') ?? undefined
    if (!code) throw failed('missing_code')
    if (url.searchParams.has('error')) throw failed('authorization_rejected')
    return { code, ...(state ? { state } : {}) }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('credential_login:')) throw error
  }
  if (value.includes('#')) {
    const [code, state] = value.split('#', 2)
    if (!code) throw failed('missing_code')
    return { code, ...(state ? { state } : {}) }
  }
  if (value.includes('code=')) {
    const params = new URLSearchParams(value)
    const code = params.get('code')
    if (!code) throw failed('missing_code')
    return { code, ...(params.get('state') ? { state: params.get('state') ?? undefined } : {}) }
  }
  if (pending.state && value === pending.state) throw failed('missing_code')
  return { code: value }
}

async function startDevice(
  provider: string,
  options: SubscriptionLoginOptions,
): Promise<{
  authorizationUrl: string
  userCode: string
  deviceCode: string
  enterpriseDomain?: string
  gateway?: string
  userCodeField?: string
}> {
  if (provider === 'openai-codex') {
    const { status, json } = await request(
      'https://auth.openai.com/api/accounts/deviceauth/usercode',
      {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ client_id: CODEX_CLIENT_ID }),
      },
    )
    const deviceCode = json?.device_auth_id
    const userCode = json?.user_code
    if (status !== 200 || typeof deviceCode !== 'string' || typeof userCode !== 'string')
      throw failed('invalid_token_response')
    return {
      authorizationUrl: 'https://auth.openai.com/codex/device',
      userCode,
      deviceCode,
      userCodeField: userCode,
    }
  }
  if (provider === 'github-copilot') {
    const domain = hostname(options.enterpriseDomain) ?? 'github.com'
    const { status, json } = await request(`https://${domain}/login/device/code`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
        'user-agent': 'GitHubCopilotChat/0.35.0',
      },
      body: new URLSearchParams({ client_id: GITHUB_CLIENT_ID, scope: 'read:user' }),
    })
    const verification = httpsUrl(json?.verification_uri)
    if (
      status !== 200 ||
      typeof json?.device_code !== 'string' ||
      typeof json.user_code !== 'string' ||
      !verification
    )
      throw failed('invalid_token_response')
    return {
      authorizationUrl: verification,
      userCode: json.user_code,
      deviceCode: json.device_code,
      ...(domain === 'github.com' ? {} : { enterpriseDomain: domain }),
    }
  }
  if (provider === 'kimi-coding') {
    const { status, json } = await request('https://auth.kimi.com/api/oauth/device_authorization', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: KIMI_CLIENT_ID }),
    })
    const verification =
      httpsUrl(json?.verification_uri_complete) ?? httpsUrl(json?.verification_uri)
    if (
      status !== 200 ||
      typeof json?.device_code !== 'string' ||
      typeof json.user_code !== 'string' ||
      !verification
    )
      throw failed('invalid_token_response')
    return {
      authorizationUrl: verification,
      userCode: json.user_code,
      deviceCode: json.device_code,
    }
  }
  if (provider === 'meta') {
    const { status, json } = await request('https://auth.meta.com/oidc/device/authorization/', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: META_CLIENT_ID }),
    })
    const verification =
      httpsUrl(json?.verification_uri_complete) ?? httpsUrl(json?.verification_uri)
    if (
      status !== 200 ||
      typeof json?.device_code !== 'string' ||
      typeof json.user_code !== 'string' ||
      !verification
    )
      throw failed('invalid_token_response')
    return {
      authorizationUrl: verification,
      userCode: json.user_code,
      deviceCode: json.device_code,
    }
  }
  if (provider === 'xai') {
    const { status, json } = await request('https://auth.x.ai/oauth2/device/code', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: XAI_CLIENT_ID, scope: XAI_SCOPE, referrer: 'pi' }),
    })
    const verification =
      httpsUrl(json?.verification_uri_complete) ?? httpsUrl(json?.verification_uri)
    if (
      status !== 200 ||
      typeof json?.device_code !== 'string' ||
      typeof json.user_code !== 'string' ||
      !verification
    )
      throw failed('invalid_token_response')
    return {
      authorizationUrl: verification,
      userCode: json.user_code,
      deviceCode: json.device_code,
    }
  }
  const gateway = options.gateway?.trim() || 'https://radius.pi.dev'
  let origin: string
  try {
    const url = new URL(gateway)
    if (url.protocol !== 'https:') throw failed('invalid_url')
    origin = url.origin
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('credential_login:')) throw error
    throw failed('invalid_url')
  }
  const { status, json } = await request(new URL('/v1/oauth/device', origin).toString(), {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: RADIUS_CLIENT_ID, scope: 'gateway offline_access' }),
  })
  const verification = httpsUrl(json?.verification_uri)
  if (
    status !== 200 ||
    typeof json?.device_code !== 'string' ||
    typeof json.user_code !== 'string' ||
    !verification
  )
    throw failed('invalid_token_response')
  return {
    authorizationUrl: verification,
    userCode: json.user_code,
    deviceCode: json.device_code,
    gateway: origin,
  }
}

/** Begin a non-ChatGPT subscription sign-in and seal what finishing it needs. */
export async function startOAuthLogin(
  call: ManagementCall,
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1'>,
  provider: string,
  options: SubscriptionLoginOptions,
): Promise<SubscriptionLoginStart> {
  if (!isOAuthProvider(provider) || provider === 'openai') throw failed('unsupported_provider')
  const flow = OAUTH_FLOWS[provider]
  const requestId = `login-${crypto.randomUUID()}`
  const expiresAt = call.now + LOGIN_TTL_MS
  if (flow === 'device') {
    const device = await startDevice(provider, options)
    const pending: Pending = {
      kind: 'oauth',
      provider,
      requestId,
      flow,
      expiresAt,
      deviceCode: device.deviceCode,
      userCode: device.userCode,
      ...(device.enterpriseDomain ? { enterpriseDomain: device.enterpriseDomain } : {}),
      ...(device.gateway ? { gateway: device.gateway } : {}),
    }
    return {
      provider,
      mode: 'device',
      authorizationUrl: device.authorizationUrl,
      userCode: device.userCode,
      login: await seal(JSON.stringify(pending), SEAL_INFO, env.CREDENTIAL_KEK_V1),
      expiresAt,
    }
  }
  const verifier = randomValue()
  const codeChallenge = await challenge(verifier)
  if (provider === 'anthropic') {
    const url = new URL('https://claude.ai/oauth/authorize')
    url.search = new URLSearchParams({
      code: 'true',
      client_id: ANTHROPIC_CLIENT_ID,
      response_type: 'code',
      redirect_uri: ANTHROPIC_REDIRECT,
      scope: ANTHROPIC_SCOPES,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state: verifier,
    }).toString()
    const pending: Pending = {
      kind: 'oauth',
      provider,
      requestId,
      flow,
      expiresAt,
      verifier,
      state: verifier,
      redirectUri: ANTHROPIC_REDIRECT,
    }
    return {
      provider,
      mode: 'redirect',
      authorizationUrl: url.toString(),
      login: await seal(JSON.stringify(pending), SEAL_INFO, env.CREDENTIAL_KEK_V1),
      expiresAt,
    }
  }
  if (provider === 'openrouter') {
    const url = new URL('https://openrouter.ai/auth')
    url.search = new URLSearchParams({
      callback_url: OPENROUTER_REDIRECT,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    }).toString()
    const pending: Pending = {
      kind: 'oauth',
      provider,
      requestId,
      flow,
      expiresAt,
      verifier,
      redirectUri: OPENROUTER_REDIRECT,
    }
    return {
      provider,
      mode: 'redirect',
      authorizationUrl: url.toString(),
      login: await seal(JSON.stringify(pending), SEAL_INFO, env.CREDENTIAL_KEK_V1),
      expiresAt,
    }
  }
  const clientId = options.clientId?.trim()
  const clientSecret = options.clientSecret?.trim()
  if (!clientId || !clientSecret) throw failed('missing_client')
  const state = randomValue()
  const nonce = randomValue()
  const dpopKey = await createDpopKey()
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: GOOGLE_REDIRECT,
    response_type: 'code',
    scope: GOOGLE_SCOPE,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
    nonce,
    access_type: 'offline',
    prompt: 'consent',
  }).toString()
  const pending: Pending = {
    kind: 'oauth',
    provider,
    requestId,
    flow,
    expiresAt,
    verifier,
    state,
    nonce,
    redirectUri: GOOGLE_REDIRECT,
    clientId,
    clientSecret,
    dpopKey,
  }
  return {
    provider,
    mode: 'redirect',
    authorizationUrl: url.toString(),
    login: await seal(JSON.stringify(pending), SEAL_INFO, env.CREDENTIAL_KEK_V1),
    expiresAt,
  }
}

async function poll(pending: Pending, now: number): Promise<Outcome> {
  const deviceCode = pending.deviceCode
  if (!deviceCode) return { status: 'spent', category: 'invalid_login' }
  if (pending.provider === 'openai-codex') {
    const { status, json } = await request(
      'https://auth.openai.com/api/accounts/deviceauth/token',
      {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ device_auth_id: deviceCode, user_code: pending.userCode }),
      },
    )
    if (status === 403 || status === 404) return { status: 'pending' }
    if (
      status === 200 &&
      typeof json?.authorization_code === 'string' &&
      typeof json.code_verifier === 'string'
    ) {
      const exchanged = await request('https://auth.openai.com/oauth/token', {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: CODEX_CLIENT_ID,
          code: json.authorization_code,
          code_verifier: json.code_verifier,
          redirect_uri: 'https://auth.openai.com/deviceauth/callback',
        }),
      })
      const token = tokens(exchanged.json, now)
      if (exchanged.status !== 200 || !token)
        return { status: 'spent', category: 'invalid_token_response' }
      return { status: 'complete', credential: { type: 'oauth', ...token } }
    }
    return deviceResult(status, json, now)
  }
  if (pending.provider === 'github-copilot') {
    const domain = pending.enterpriseDomain ?? 'github.com'
    const { status, json } = await request(`https://${domain}/login/oauth/access_token`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
        'user-agent': 'GitHubCopilotChat/0.35.0',
      },
      body: new URLSearchParams({
        client_id: GITHUB_CLIENT_ID,
        device_code: deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }),
    })
    if (
      status === 200 &&
      typeof json?.access_token === 'string' &&
      json.access_token.trim().length >= 8
    ) {
      const copilot = await request(`https://api.${domain}/copilot_internal/v2/token`, {
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${json.access_token}`,
          'user-agent': 'GitHubCopilotChat/0.35.0',
        },
      })
      const session = copilot.json?.token
      const expiresAt = copilot.json?.expires_at
      if (
        copilot.status !== 200 ||
        typeof session !== 'string' ||
        session.trim().length < 8 ||
        typeof expiresAt !== 'number'
      )
        return { status: 'spent', category: 'invalid_token_response' }
      const models = await githubCopilotModels(session, pending.enterpriseDomain, true)
      if (!models.ok) return { status: 'spent', category: models.category }
      return {
        status: 'complete',
        credential: {
          type: 'oauth',
          access: session,
          refresh: json.access_token,
          expires: expiresAt * 1000 - 5 * 60_000,
          ...(pending.enterpriseDomain ? { enterpriseUrl: pending.enterpriseDomain } : {}),
          availableModelIds: models.availableModelIds,
          availableClassifierModelIds: models.availableClassifierModelIds,
        },
      }
    }
    return deviceResult(status, json, now)
  }
  if (pending.provider === 'kimi-coding') {
    const { status, json } = await request('https://auth.kimi.com/api/oauth/token', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: KIMI_CLIENT_ID,
        device_code: deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }),
    })
    return deviceResult(status, json, now)
  }
  if (pending.provider === 'meta') {
    const { status, json } = await request('https://auth.meta.com/oidc/device/token/', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: deviceCode,
        client_id: META_CLIENT_ID,
      }),
    })
    if (status === 200 && typeof json?.access_token === 'string') {
      const minted = await request('https://api.meta.ai/muse-code/key', {
        method: 'POST',
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${json.access_token}`,
          'content-type': 'application/json',
          'x-api-version': '1.0.0',
        },
        body: '{}',
      })
      const apiKey = minted.json?.api_key
      if (minted.status === 401 || minted.status === 403)
        return { status: 'spent', category: 'authorization_rejected' }
      if (typeof apiKey !== 'string' || apiKey.trim().length < 8)
        return { status: 'spent', category: 'invalid_token_response' }
      return {
        status: 'complete',
        credential: {
          type: 'oauth',
          access: apiKey,
          refresh: json.access_token,
          expires: now + 24 * 60 * 60_000,
        },
      }
    }
    return deviceResult(status, json, now)
  }
  if (pending.provider === 'xai') {
    const { status, json } = await request('https://auth.x.ai/oauth2/token', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        client_id: XAI_CLIENT_ID,
        device_code: deviceCode,
      }),
    })
    const outcome = deviceResult(status, json, now)
    if (outcome.status !== 'complete') return outcome
    return {
      status: 'complete',
      credential: { ...outcome.credential, expires: outcome.credential.expires - 5 * 60_000 },
    }
  }
  const gateway = pending.gateway
  if (!gateway) return { status: 'spent', category: 'invalid_login' }
  const { status, json } = await request(new URL('/v1/oauth/token', gateway).toString(), {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      client_id: RADIUS_CLIENT_ID,
      device_code: deviceCode,
    }),
  })
  const outcome = deviceResult(status, json, now)
  if (outcome.status !== 'complete') return outcome
  return { status: 'complete', credential: { ...outcome.credential, gateway } }
}

async function exchangeRedirect(
  pending: Pending,
  callbackUrl: string,
  now: number,
): Promise<Outcome> {
  const pasted = pastedCode(callbackUrl, pending)
  if (pending.state && pasted.state !== pending.state)
    return { status: 'refused', category: 'state_mismatch' }
  if (pending.provider === 'anthropic') {
    const { status, json } = await request('https://platform.claude.com/v1/oauth/token', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: ANTHROPIC_CLIENT_ID,
        code: pasted.code,
        state: pasted.state ?? pending.state,
        redirect_uri: pending.redirectUri,
        code_verifier: pending.verifier,
      }),
    })
    const token = tokens(json, now, 5 * 60_000)
    if (status === 200 && token)
      return { status: 'complete', credential: { type: 'oauth', ...token } }
    if (status >= 400 && status < 500) return { status: 'refused', category: 'token_rejected' }
    return { status: 'spent', category: 'invalid_token_response' }
  }
  if (pending.provider === 'openrouter') {
    const { status, json } = await request('https://openrouter.ai/api/v1/auth/keys', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({
        code: pasted.code,
        code_verifier: pending.verifier,
        code_challenge_method: 'S256',
      }),
    })
    const key = json?.key
    if (status === 200 && typeof key === 'string' && key.trim().length >= 8)
      return {
        status: 'complete',
        credential: { type: 'oauth', access: key, refresh: '', expires: Number.MAX_SAFE_INTEGER },
      }
    if (status >= 400 && status < 500) return { status: 'refused', category: 'token_rejected' }
    return { status: 'spent', category: 'invalid_token_response' }
  }
  const key = pending.dpopKey
  if (!key || !pending.clientId || !pending.clientSecret || !pending.verifier || !pending.nonce)
    return { status: 'spent', category: 'invalid_login' }
  const jti = base64url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pasted.code))),
  )
  const proof = await googleDpopProof(key, { jti })
  const { status, json } = await request('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/x-www-form-urlencoded',
      DPoP: proof,
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: pasted.code,
      code_verifier: pending.verifier,
      redirect_uri: pending.redirectUri ?? GOOGLE_REDIRECT,
      client_id: pending.clientId,
      client_secret: pending.clientSecret,
    }),
  })
  const token = tokens(json, now)
  const scope = typeof json?.scope === 'string' ? json.scope : ''
  if (
    !scope.split(' ').includes('https://www.googleapis.com/auth/generative-language.peruserquota')
  ) {
    if (status === 200) return { status: 'spent', category: 'missing_scope' }
  }
  if (status === 200 && token)
    return {
      status: 'complete',
      credential: {
        type: 'oauth',
        ...token,
        clientId: pending.clientId,
        clientSecret: pending.clientSecret,
        dpopKey: key,
      },
    }
  if (status >= 400 && status < 500) return { status: 'refused', category: 'token_rejected' }
  return { status: 'spent', category: 'invalid_token_response' }
}

const credentialContext = (requestId: string) => `${SEAL_INFO}:credential:${requestId}`

async function register(
  call: ManagementCall,
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1'>,
  pending: Pending,
  secret: string,
  expectedCredentialId: string | null | undefined,
): Promise<CredentialMetadata> {
  const registered = await putCredential(call, env, {
    provider: pending.provider,
    requestId: pending.requestId,
    kind: 'oauth_subscription',
    secret,
    expectedCredentialId,
  })
  try {
    await forgetSubscriptionLogin(call.db, pending.requestId)
  } catch {
    console.error(`Forgetting subscription login ${pending.requestId} failed`)
  }
  return registered
}

/**
 * Finish a non-ChatGPT sign-in. A device login that is still waiting throws
 * `credential_login: pending` so the operator can ask again without starting over.
 */
export async function finishOAuthLogin(
  call: ManagementCall,
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1'>,
  input: { callbackUrl: string; expectedCredentialId?: string | null },
  payload: unknown,
): Promise<CredentialMetadata> {
  const parsed = v.safeParse(pendingSchema, payload)
  if (!parsed.success || !isOAuthProvider(parsed.output.provider)) throw failed('invalid_login')
  const pending = parsed.output
  if (v.safeParse(ExpectedCredentialIdSchema, input.expectedCredentialId).success === false)
    throw new TypeError('Invalid subscription login')
  await forgetExpiredSubscriptionLogins(call.db, call.now)
  const already = await registeredCredential(call, pending.requestId)
  if (already) return already
  const existing = await findSubscriptionLogin(call.db, pending.requestId)
  if (existing?.sealedCredential) {
    const text = await unseal(
      existing.sealedCredential,
      credentialContext(pending.requestId),
      env.CREDENTIAL_KEK_V1,
    )
    return register(call, env, pending, text, input.expectedCredentialId)
  }
  if (
    existing?.abandonedAt != null ||
    (existing?.exchangeStartedAt != null && existing.claimedAt <= Date.now() - CLAIM_MS)
  )
    throw failed('sign_in_again')
  if (pending.expiresAt <= Date.now()) throw failed('expired')
  const claim = { claimId: crypto.randomUUID(), claimedAt: Date.now() }
  const claimed = await claimSubscriptionLogin(call.db, {
    requestId: pending.requestId,
    ...claim,
    staleBefore: claim.claimedAt - CLAIM_MS,
    keepUntil: pending.expiresAt + KEEP_MS,
  })
  if (!claimed) throw failed('in_progress')
  if (
    !(await startSubscriptionExchange(call.db, {
      ...claim,
      requestId: pending.requestId,
      startedAt: Date.now(),
    }))
  )
    throw failed('in_progress')
  if (
    !(await markSubscriptionCodePosted(call.db, {
      requestId: pending.requestId,
      claimId: claim.claimId,
      postedAt: Date.now(),
    }))
  )
    throw failed('in_progress')
  let outcome: Outcome
  try {
    outcome =
      pending.flow === 'device'
        ? await poll(pending, Date.now())
        : await exchangeRedirect(pending, input.callbackUrl, Date.now())
  } catch (error) {
    const category =
      error instanceof Error ? /^credential_login: (\w+)$/.exec(error.message)?.[1] : undefined
    const retryable = category === 'missing_code' || category === 'authorization_rejected'
    if (retryable) {
      await releaseRefusedSubscriptionLogin(call.db, pending.requestId, claim.claimId)
      throw error
    }
    await abandonSubscriptionLogin(call.db, {
      requestId: pending.requestId,
      claimId: claim.claimId,
      at: Date.now(),
    })
    throw error
  }
  if (outcome.status === 'pending') {
    await releaseRefusedSubscriptionLogin(call.db, pending.requestId, claim.claimId)
    throw failed('pending')
  }
  if (outcome.status === 'refused') {
    await releaseRefusedSubscriptionLogin(call.db, pending.requestId, claim.claimId)
    throw failed(outcome.category)
  }
  if (outcome.status === 'spent') {
    await abandonSubscriptionLogin(call.db, {
      requestId: pending.requestId,
      claimId: claim.claimId,
      at: Date.now(),
    })
    throw failed(outcome.category)
  }
  const secret = JSON.stringify(outcome.credential)
  const sealedCredential = await seal(
    secret,
    credentialContext(pending.requestId),
    env.CREDENTIAL_KEK_V1,
  )
  await keepSubscriptionCredential(call.db, {
    requestId: pending.requestId,
    claimId: claim.claimId,
    sealedCredential,
  })
  return register(call, env, pending, secret, input.expectedCredentialId)
}
