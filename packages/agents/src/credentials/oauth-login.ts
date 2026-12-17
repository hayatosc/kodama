/**
 * Settings sign-in for Google AI Ultra. The operator supplies the desktop OAuth client, and the
 * Worker exchanges the pasted redirect because Pi's login binds a loopback server. Every other Pi
 * subscription is started with `pnpm agent credentials login`, which calls Pi's login in Node.
 * Pi owns the third-party client ids.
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
import { isOAuthProvider } from './provider-catalog.ts'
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
const GOOGLE_SCOPE =
  'openid email profile https://www.googleapis.com/auth/generative-language.peruserquota'
const GOOGLE_REDIRECT = 'http://127.0.0.1:1455/oauth2callback'
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'

/** Extra fields the settings form collects for providers whose login needs them. */
export interface SubscriptionLoginOptions {
  clientId?: string
  clientSecret?: string
  enterpriseDomain?: string
  gateway?: string
}

interface DpopKey {
  kty: string
  crv: string
  x: string
  y: string
  d: string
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
  verifier: v.optional(v.string()),
  state: v.optional(v.string()),
  redirectUri: v.optional(v.string()),
  nonce: v.optional(v.string()),
  clientId: v.optional(v.string()),
  clientSecret: v.optional(v.string()),
  dpopKey: v.optional(dpopSchema),
})

type Pending = v.InferOutput<typeof pendingSchema>

type Outcome =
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

function tokens(
  json: Record<string, unknown> | undefined,
  now: number,
): { access: string; refresh: string; expires: number } | undefined {
  const access = json?.access_token
  const refresh = json?.refresh_token
  const expiresIn = json?.expires_in
  if (typeof access !== 'string' || access.trim().length < 8) return undefined
  if (typeof refresh !== 'string' || refresh.trim().length < 8) return undefined
  if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0)
    return undefined
  return { access, refresh, expires: now + expiresIn * 1000 }
}

/** A DPoP proof for Google's token endpoint. A supplied `iat` is kept. */
async function googleDpopProof(key: DpopKey, claims: Record<string, unknown>): Promise<string> {
  const header = {
    typ: 'dpop+jwt',
    alg: 'ES256',
    jwk: { kty: key.kty, crv: key.crv, x: key.x, y: key.y },
  }
  const { iat = Math.floor(Date.now() / 1000), ...rest } = claims
  const payload = { ...rest, htm: 'POST', htu: GOOGLE_TOKEN_URL, iat }
  const encoder = new TextEncoder()
  const input = `${base64url(encoder.encode(JSON.stringify(header)))}.${base64url(encoder.encode(JSON.stringify(payload)))}`
  const signingKey = await crypto.subtle.importKey(
    'jwk',
    key,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    encoder.encode(input),
  )
  return `${input}.${base64url(new Uint8Array(signature))}`
}

async function createDpopKey(): Promise<DpopKey> {
  const generated = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
  ])
  if (!('privateKey' in generated)) throw failed('invalid_token_response')
  const jwk = await crypto.subtle.exportKey('jwk', generated.privateKey)
  if (jwk instanceof ArrayBuffer || !jwk.kty || !jwk.crv || !jwk.x || !jwk.y || !jwk.d)
    throw failed('invalid_token_response')
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }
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

/** Begin a Google AI Ultra sign-in. Other Pi subscriptions are CLI logins. */
export async function startOAuthLogin(
  call: ManagementCall,
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1'>,
  provider: string,
  options: SubscriptionLoginOptions,
): Promise<SubscriptionLoginStart> {
  if (!isOAuthProvider(provider) || provider === 'openai') throw failed('unsupported_provider')
  if (provider !== 'google-ai-ultra') throw failed('use_cli')
  const clientId = options.clientId?.trim()
  const clientSecret = options.clientSecret?.trim()
  if (!clientId || !clientSecret) throw failed('missing_client')
  const requestId = `login-${crypto.randomUUID()}`
  const expiresAt = call.now + LOGIN_TTL_MS
  const verifier = randomValue()
  const codeChallenge = await challenge(verifier)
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
    flow: 'client',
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

async function exchangeGoogle(
  pending: Pending,
  callbackUrl: string,
  now: number,
): Promise<Outcome> {
  const pasted = pastedCode(callbackUrl, pending)
  if (pending.state && pasted.state !== pending.state)
    return { status: 'refused', category: 'state_mismatch' }
  const key = pending.dpopKey
  if (!key || !pending.clientId || !pending.clientSecret || !pending.verifier)
    return { status: 'spent', category: 'invalid_login' }
  const jti = base64url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pasted.code))),
  )
  const proof = await googleDpopProof(key, { jti })
  const { status, json } = await request(GOOGLE_TOKEN_URL, {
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

/** Finish a Google AI Ultra sign-in. Other providers are completed by the CLI. */
export async function finishOAuthLogin(
  call: ManagementCall,
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1'>,
  input: { callbackUrl: string; expectedCredentialId?: string | null },
  payload: unknown,
): Promise<CredentialMetadata> {
  const parsed = v.safeParse(pendingSchema, payload)
  if (!parsed.success || !isOAuthProvider(parsed.output.provider)) throw failed('invalid_login')
  const pending = parsed.output
  if (pending.provider !== 'google-ai-ultra') throw failed('use_cli')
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
    outcome = await exchangeGoogle(pending, input.callbackUrl, Date.now())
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
