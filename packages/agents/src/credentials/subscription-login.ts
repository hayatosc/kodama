/**
 * Sign in with ChatGPT from the settings UI. Pi's login runs a callback server on port 1455, which a
 * Worker cannot, so this follows the same public-client flow with the manual step Pi also offers:
 * the operator signs in, and pastes the `127.0.0.1:1455` address the browser could not open. The
 * PKCE verifier and state travel to the UI sealed with a key derived from the KEK, so nothing is
 * stored until the credential itself is registered.
 * @see docs/credentials.md — Signing in from the UI
 * @module
 */
import type { OAuthCredential } from '@earendil-works/pi-ai'
import * as v from 'valibot'
import { installationId } from '../control-plane/installation.service.ts'
import type { ManagementCall } from '../control-plane/workflows/agents.service.ts'
import type { AgentEnv } from '../env.ts'
import type { CredentialMetadata, SubscriptionLoginStart } from '../protocol.ts'
import { putCredential, registeredCredential } from './management.service.ts'

const AUTHORIZE_URL = 'https://auth.openai.com/api/accounts/authorize'
const TOKEN_URL = 'https://auth.openai.com/api/accounts/oauth/token'
const RESOURCE = 'https://api.openai.com/v1'
// OpenAI registers only this redirect for the dynamic client; the browser never reaches it here.
const REDIRECT_URI = 'http://127.0.0.1:1455/auth/callback'
const DIRECT_SCOPE = 'chatgpt.tokens.use.direct'
const SCOPE = `openid profile email offline_access resource.invoke ${DIRECT_SCOPE}`
const LOGIN_TTL_MS = 15 * 60_000
const SEAL_INFO = 'kodama-subscription-login-v1'

const pendingSchema = v.strictObject({
  provider: v.literal('openai'),
  requestId: v.string(),
  state: v.string(),
  verifier: v.string(),
  expiresAt: v.number(),
})

type PendingLogin = v.InferOutput<typeof pendingSchema>

const finishSchema = v.strictObject({
  login: v.pipe(v.string(), v.maxLength(4096)),
  callbackUrl: v.pipe(v.string(), v.maxLength(8192)),
})

const tokenString = v.pipe(
  v.string(),
  v.check((value) => value.trim().length >= 8),
)
const tokenSchema = v.object({
  access_token: tokenString,
  refresh_token: tokenString,
  id_token: tokenString,
  expires_in: v.pipe(
    v.number(),
    v.finite(),
    v.check((value) => value > 0),
  ),
  scope: v.string(),
})
const rejectionSchema = v.object({
  error: v.union([v.string(), v.object({ code: v.string() })]),
})

function failed(category: string): Error {
  return new Error(`credential_login: ${category}`)
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}

function fromBase64url(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replaceAll('-', '+').replaceAll('_', '/')
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0))
}

function randomValue(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)))
}

async function sealKey(kek: string): Promise<CryptoKey> {
  try {
    const bytes = Uint8Array.from(atob(kek), (character) => character.charCodeAt(0))
    if (bytes.byteLength !== 32) throw new Error('Invalid encryption key')
    const material = await crypto.subtle.importKey('raw', bytes, 'HKDF', false, ['deriveKey'])
    return await crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: new Uint8Array(),
        info: new TextEncoder().encode(SEAL_INFO),
      },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )
  } catch {
    throw new Error('credential_unavailable: invalid encryption key')
  }
}

async function seal(pending: PendingLogin, kek: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(SEAL_INFO) },
    await sealKey(kek),
    new TextEncoder().encode(JSON.stringify(pending)),
  )
  const sealed = new Uint8Array(12 + ciphertext.byteLength)
  sealed.set(iv)
  sealed.set(new Uint8Array(ciphertext), 12)
  return base64url(sealed)
}

async function unseal(login: string, kek: string): Promise<PendingLogin> {
  const key = await sealKey(kek)
  try {
    const sealed = fromBase64url(login)
    const plaintext = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: sealed.slice(0, 12),
        additionalData: new TextEncoder().encode(SEAL_INFO),
      },
      key,
      sealed.slice(12),
    )
    return v.parse(pendingSchema, JSON.parse(new TextDecoder().decode(plaintext)))
  } catch {
    throw failed('invalid_login')
  }
}

/** Build the ChatGPT sign-in address for this installation and seal what finishing needs. */
export async function startSubscriptionLogin(
  call: ManagementCall,
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1'>,
  provider: string,
): Promise<SubscriptionLoginStart> {
  if (provider !== 'openai') throw failed('unsupported_provider')
  const installId = await installationId(call.db, call.now)
  const verifier = randomValue()
  const challenge = base64url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
  )
  const pending: PendingLogin = {
    provider,
    requestId: `login-${crypto.randomUUID()}`,
    state: randomValue(),
    verifier,
    expiresAt: call.now + LOGIN_TTL_MS,
  }
  const authorizationUrl = new URL(AUTHORIZE_URL)
  authorizationUrl.search = new URLSearchParams({
    client_id: 'dynamic_agent_client',
    agent_name_hint: 'kodama',
    ext_agent_host_id: `urn:uuid:${installId.toLowerCase()}`,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    resource: RESOURCE,
    scope: SCOPE,
    state: pending.state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    nonce: randomValue(),
  }).toString()
  return {
    authorizationUrl: authorizationUrl.toString(),
    login: await seal(pending, env.CREDENTIAL_KEK_V1),
    expiresAt: pending.expiresAt,
  }
}

/** The code and issued client from the address the browser was sent to. */
function authorization(callbackUrl: string, state: string): { code: string; clientId: string } {
  let url: URL
  try {
    url = new URL(callbackUrl.trim())
  } catch {
    throw failed('invalid_url')
  }
  const expected = new URL(REDIRECT_URI)
  if (url.origin !== expected.origin || url.pathname !== expected.pathname)
    throw failed('wrong_redirect')
  if (url.searchParams.has('error')) throw failed('authorization_rejected')
  const code = url.searchParams.get('code')
  if (!code) throw failed('missing_code')
  if (url.searchParams.get('state') !== state) throw failed('state_mismatch')
  const clientId = url.searchParams.get('client_id')?.trim()
  if (!clientId) throw failed('missing_client_id')
  return { code, clientId }
}

async function exchange(
  code: string,
  clientId: string,
  pending: PendingLogin,
  now: number,
): Promise<OAuthCredential> {
  let response: Response
  let body: unknown
  try {
    response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        code,
        code_verifier: pending.verifier,
        redirect_uri: REDIRECT_URI,
        resource: RESOURCE,
      }),
      signal: AbortSignal.timeout(15_000),
      redirect: 'manual',
    })
    body = await response.json().catch(() => undefined)
  } catch {
    throw failed('network')
  }
  if (!response.ok) {
    const parsed = v.safeParse(rejectionSchema, body)
    const reason = parsed.success
      ? typeof parsed.output.error === 'string'
        ? parsed.output.error
        : parsed.output.error.code
      : undefined
    // Provider bodies are untrusted, so only a known OAuth error code is passed on.
    const known = ['invalid_grant', 'invalid_client', 'invalid_request', 'access_denied']
    throw failed(
      `token_rejected_${response.status}${reason && known.includes(reason) ? `_${reason}` : ''}`,
    )
  }
  const parsed = v.safeParse(tokenSchema, body)
  if (!parsed.success) throw failed('invalid_token_response')
  const scopes = parsed.output.scope.trim().split(/\s+/)
  if (!scopes.includes(DIRECT_SCOPE)) throw failed('missing_scope')
  return {
    type: 'oauth',
    access: parsed.output.access_token,
    refresh: parsed.output.refresh_token,
    // Match Pi's login payload: keep three minutes of clock/network margin.
    expires: now + parsed.output.expires_in * 1000 - 3 * 60_000,
    clientId,
    scopes,
  }
}

/**
 * Exchange the code in the pasted address and register the subscription as a new credential.
 * Finishing the same login again returns the credential it registered, without a second exchange.
 */
export async function finishSubscriptionLogin(
  call: ManagementCall,
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1'>,
  request: unknown,
): Promise<CredentialMetadata> {
  const input = v.safeParse(finishSchema, request)
  if (!input.success) throw new TypeError('Invalid subscription login')
  const pending = await unseal(input.output.login, env.CREDENTIAL_KEK_V1)
  const registered = await registeredCredential(call, pending.requestId)
  if (registered) return registered
  if (pending.expiresAt <= call.now) throw failed('expired')
  const { code, clientId } = authorization(input.output.callbackUrl, pending.state)
  const credential = await exchange(code, clientId, pending, call.now)
  return putCredential(call, env, {
    provider: pending.provider,
    requestId: pending.requestId,
    kind: 'oauth_subscription',
    secret: JSON.stringify(credential),
  })
}
