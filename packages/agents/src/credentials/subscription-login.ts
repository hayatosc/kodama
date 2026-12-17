import type { OAuthCredential } from '@earendil-works/pi-ai'
import * as v from 'valibot'
import { oauthTokenExpiry } from '../lib/oauth-token-expiry.ts'
import { installationId } from '../control-plane/installation.service.ts'
import type { ManagementCall } from '../control-plane/workflows/agents.service.ts'
import type { AgentEnv } from '../env.ts'
import type { CredentialMetadata, SubscriptionLoginStart } from '../protocol.ts'
import {
  ExpectedCredentialIdSchema,
  putCredential,
  registeredCredential,
} from './management.service.ts'
import {
  abandonSubscriptionLogin,
  claimSubscriptionLogin,
  findSubscriptionLogin,
  forgetExpiredSubscriptionLogins,
  forgetSubscriptionLogin,
  keepSubscriptionCredential,
  markSubscriptionCodePosted,
  recordSubscriptionClient,
  releaseRefusedSubscriptionLogin,
  releaseSubscriptionLogin,
  startSubscriptionExchange,
  subscriptionClient,
} from './subscription-login.repository.ts'
import { findProviderCredential } from './vault.repository.ts'

const ISSUER = 'https://auth.openai.com'
const AUTHORIZE_URL = `${ISSUER}/api/accounts/authorize`
const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`
const RESOURCE = 'https://api.openai.com/v1'
const DYNAMIC_CLIENT = 'dynamic_agent_client'
const REDIRECT_URI = 'http://127.0.0.1:1455/auth/callback'
const DIRECT_SCOPE = 'chatgpt.tokens.use.direct'
const SCOPE = `openid profile email offline_access resource.invoke ${DIRECT_SCOPE}`
const LOGIN_TTL_MS = 15 * 60_000
const SEAL_INFO = 'kodama-subscription-login-v1'
const KEEP_MS = 60 * 60_000
const EXCHANGE_MS = 15_000
const CLAIM_MS = 30_000
const KEEP_ATTEMPTS = 3
const RELEASE_ATTEMPTS = 3
const WAIT_MS = 25_000
const POLL_MS = 500

const pendingSchema = v.strictObject({
  provider: v.literal('openai'),
  requestId: v.string(),
  state: v.string(),
  verifier: v.string(),
  nonce: v.string(),
  clientId: v.optional(v.string()),
  expiresAt: v.number(),
})

type PendingLogin = v.InferOutput<typeof pendingSchema>

const finishSchema = v.strictObject({
  expectedCredentialId: ExpectedCredentialIdSchema,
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
  token_type: v.pipe(
    v.string(),
    v.check((value) => value.toLowerCase() === 'bearer'),
  ),
})
const keptSchema = v.strictObject({
  secret: v.string(),
  clientId: v.string(),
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
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/')
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')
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

async function seal(text: string, context: string, kek: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(context) },
    await sealKey(kek),
    new TextEncoder().encode(text),
  )
  const sealed = new Uint8Array(12 + ciphertext.byteLength)
  sealed.set(iv)
  sealed.set(new Uint8Array(ciphertext), 12)
  return base64url(sealed)
}

async function unseal(sealed: string, context: string, kek: string): Promise<string> {
  const key = await sealKey(kek)
  try {
    const bytes = fromBase64url(sealed)
    const plaintext = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: bytes.slice(0, 12),
        additionalData: new TextEncoder().encode(context),
      },
      key,
      bytes.slice(12),
    )
    return new TextDecoder().decode(plaintext)
  } catch {
    throw failed('invalid_login')
  }
}

async function unsealPending(login: string, kek: string): Promise<PendingLogin> {
  const text = await unseal(login, SEAL_INFO, kek)
  try {
    return v.parse(pendingSchema, JSON.parse(text))
  } catch {
    throw failed('invalid_login')
  }
}

const credentialContext = (requestId: string) => `${SEAL_INFO}:credential:${requestId}`

export async function startSubscriptionLogin(
  call: ManagementCall,
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1'>,
  provider: string,
): Promise<SubscriptionLoginStart> {
  if (provider !== 'openai') throw failed('unsupported_provider')
  const installId = await installationId(call.db, call.now)
  const current = await findProviderCredential(call.db, provider)
  const clientId =
    current === undefined ? undefined : await subscriptionClient(call.db, current.credentialId)
  const verifier = randomValue()
  const challenge = base64url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
  )
  const pending: PendingLogin = {
    provider,
    requestId: `login-${crypto.randomUUID()}`,
    state: randomValue(),
    verifier,
    nonce: randomValue(),
    ...(clientId === undefined ? {} : { clientId }),
    expiresAt: call.now + LOGIN_TTL_MS,
  }
  const authorizationUrl = new URL(AUTHORIZE_URL)
  authorizationUrl.search = new URLSearchParams({
    ...(clientId === undefined
      ? { client_id: DYNAMIC_CLIENT, agent_name_hint: 'kodama' }
      : { client_id: clientId }),
    ext_agent_host_id: `urn:uuid:${installId.toLowerCase()}`,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    resource: RESOURCE,
    scope: SCOPE,
    state: pending.state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    nonce: pending.nonce,
  }).toString()
  return {
    authorizationUrl: authorizationUrl.toString(),
    login: await seal(JSON.stringify(pending), SEAL_INFO, env.CREDENTIAL_KEK_V1),
    expiresAt: pending.expiresAt,
  }
}

function authorization(
  callbackUrl: string,
  pending: PendingLogin,
): { code: string; clientId: string } {
  let url: URL
  try {
    url = new URL(callbackUrl.trim())
  } catch {
    throw failed('invalid_url')
  }
  const expected = new URL(REDIRECT_URI)
  if (url.origin !== expected.origin || url.pathname !== expected.pathname)
    throw failed('wrong_redirect')
  if (
    ['state', 'code', 'client_id', 'error'].some((key) => url.searchParams.getAll(key).length > 1)
  )
    throw failed('invalid_url')
  if (url.searchParams.get('state') !== pending.state) throw failed('state_mismatch')
  if (url.searchParams.has('error')) throw failed('authorization_rejected')
  const code = url.searchParams.get('code')
  if (!code) throw failed('missing_code')
  const clientId = url.searchParams.get('client_id')?.trim() || pending.clientId
  if (!clientId) throw failed('missing_client_id')
  if (pending.clientId !== undefined && clientId !== pending.clientId)
    throw failed('client_mismatch')
  return { code, clientId }
}

type ExchangeFailure = { error: Error; spent: boolean }

const claimsSchema = v.object({
  iss: v.literal(ISSUER),
  sub: v.pipe(v.string(), v.nonEmpty()),
  aud: v.union([v.string(), v.array(v.string())]),
  azp: v.optional(v.string()),
  exp: v.number(),
  iat: v.number(),
  nonce: v.string(),
})

function validEndpointIdToken(
  token: string,
  clientId: string,
  nonce: string,
  now: number,
): boolean {
  const parts = token.split('.')
  const [header, payload, signature] = parts
  if (parts.length !== 3 || !header || !payload || !signature) return false
  try {
    const decode = (part: string): unknown =>
      JSON.parse(new TextDecoder().decode(fromBase64url(part)))
    const algorithm = v.safeParse(v.object({ alg: v.literal('RS256') }), decode(header))
    const parsed = v.safeParse(claimsSchema, decode(payload))
    if (!algorithm.success || !parsed.success) return false
    const claims = parsed.output
    const audience = typeof claims.aud === 'string' ? [claims.aud] : claims.aud
    return (
      audience.length === 1 &&
      audience[0] === clientId &&
      (claims.azp === undefined || claims.azp === clientId) &&
      claims.exp > now / 1000 &&
      claims.nonce === nonce
    )
  } catch {
    return false
  }
}

async function exchange(
  code: string,
  clientId: string,
  pending: PendingLogin,
  now: number,
): Promise<{ tokens: OAuthCredential } | ExchangeFailure> {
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
      signal: AbortSignal.timeout(EXCHANGE_MS),
      redirect: 'manual',
    })
    body = await response.json().catch(() => undefined)
  } catch {
    return { error: failed('network'), spent: true }
  }
  if (!response.ok) {
    const parsed = v.safeParse(rejectionSchema, body)
    const reason = parsed.success
      ? typeof parsed.output.error === 'string'
        ? parsed.output.error
        : parsed.output.error.code
      : undefined
    const known = ['invalid_grant', 'invalid_client', 'invalid_request', 'access_denied']
    return {
      error: failed(
        `token_rejected_${response.status}${reason && known.includes(reason) ? `_${reason}` : ''}`,
      ),
      spent: response.status < 400 || response.status >= 500 || reason === 'invalid_grant',
    }
  }
  const parsed = v.safeParse(tokenSchema, body)
  if (response.status !== 200 || !parsed.success)
    return { error: failed('invalid_token_response'), spent: true }
  const expires = oauthTokenExpiry(now, parsed.output.expires_in, 3 * 60_000)
  if (expires === undefined) return { error: failed('invalid_token_response'), spent: true }
  const scopes = parsed.output.scope.trim().split(/\s+/)
  if (!scopes.includes(DIRECT_SCOPE)) return { error: failed('missing_scope'), spent: true }
  if (!validEndpointIdToken(parsed.output.id_token, clientId, pending.nonce, Date.now()))
    return { error: failed('invalid_id_token'), spent: true }
  return {
    tokens: {
      type: 'oauth',
      access: parsed.output.access_token,
      refresh: parsed.output.refresh_token,
      expires,
      clientId,
      scopes,
    },
  }
}

async function register(
  call: ManagementCall,
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1'>,
  pending: PendingLogin,
  kept: v.InferOutput<typeof keptSchema>,
  expectedCredentialId: string | null | undefined,
): Promise<CredentialMetadata> {
  const registered = await putCredential(call, env, {
    provider: pending.provider,
    requestId: pending.requestId,
    kind: 'oauth_subscription',
    secret: kept.secret,
    expectedCredentialId,
  })
  try {
    await recordSubscriptionClient(call.db, {
      credentialId: registered.credentialId,
      clientId: kept.clientId,
    })
  } catch {
    console.error(`Recording the client of credential ${registered.credentialId} failed`)
  }
  try {
    await forgetSubscriptionLogin(call.db, pending.requestId)
  } catch {
    console.error(`Forgetting subscription login ${pending.requestId} failed`)
  }
  return registered
}

async function finishClaimed(
  call: ManagementCall,
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1'>,
  pending: PendingLogin,
  code: { code: string; clientId: string },
  claim: { claimId: string; claimedAt: number },
  expectedCredentialId: string | null | undefined,
): Promise<CredentialMetadata | undefined> {
  const { requestId } = pending
  const release = async (): Promise<boolean> => {
    for (let attempt = 0; attempt < RELEASE_ATTEMPTS; attempt++) {
      try {
        await releaseSubscriptionLogin(call.db, requestId, claim.claimId)
        return true
      } catch {}
    }
    console.error(`Releasing subscription login ${requestId} failed`)
    return false
  }
  const releaseRefused = async (): Promise<boolean> => {
    for (let attempt = 0; attempt < RELEASE_ATTEMPTS; attempt++) {
      try {
        await releaseRefusedSubscriptionLogin(call.db, requestId, claim.claimId)
        return true
      } catch {}
    }
    console.error(`Releasing refused subscription login ${requestId} failed`)
    return false
  }
  const abandon = async () => {
    try {
      await abandonSubscriptionLogin(call.db, { requestId, claimId: claim.claimId, at: Date.now() })
    } catch {
      console.error(`Abandoning subscription login ${requestId} failed`)
    }
  }
  const timeLeft = () => Date.now() + EXCHANGE_MS < claim.claimedAt + CLAIM_MS
  const expired = () => pending.expiresAt <= Date.now()
  try {
    const late = await registeredCredential(call, requestId)
    if (late) {
      await release()
      return late
    }
    if (expired()) {
      await release()
      throw failed('expired')
    }
    if (!timeLeft()) {
      await release()
      return undefined
    }
    if (!(await startSubscriptionExchange(call.db, { ...claim, requestId, startedAt: Date.now() })))
      return undefined
  } catch (error) {
    await release()
    throw error
  }
  if (expired()) {
    if (!(await release())) throw failed('sign_in_again')
    throw failed('expired')
  }
  if (!timeLeft()) {
    if (!(await release())) throw failed('sign_in_again')
    return undefined
  }
  try {
    if (
      !(await markSubscriptionCodePosted(call.db, {
        requestId,
        claimId: claim.claimId,
        postedAt: Date.now(),
      }))
    )
      return undefined
  } catch (error) {
    await release()
    throw error
  }
  const exchanged = await exchange(code.code, code.clientId, pending, Date.now())
  if (!('tokens' in exchanged)) {
    if (exchanged.spent) await abandon()
    else if (!(await releaseRefused())) throw failed('sign_in_again')
    throw exchanged.error
  }
  const kept = { secret: JSON.stringify(exchanged.tokens), clientId: code.clientId }
  const sealedCredential = await seal(
    JSON.stringify(kept),
    credentialContext(requestId),
    env.CREDENTIAL_KEK_V1,
  )
  let keptCopy = false
  for (let attempt = 0; attempt < KEEP_ATTEMPTS; attempt++) {
    try {
      keptCopy = await keepSubscriptionCredential(call.db, {
        requestId,
        claimId: claim.claimId,
        sealedCredential,
      })
      break
    } catch {}
  }
  try {
    return await register(call, env, pending, kept, expectedCredentialId)
  } catch (error) {
    let registered: CredentialMetadata | undefined
    let copy: string | null | undefined
    try {
      registered = await registeredCredential(call, requestId)
      if (!registered && !keptCopy)
        copy = (await findSubscriptionLogin(call.db, requestId))?.sealedCredential
    } catch {
      throw error
    }
    if (registered) return registered
    if (keptCopy || copy) throw error
    await abandon()
    throw failed('sign_in_again')
  }
}

export async function finishSubscriptionLogin(
  call: ManagementCall,
  env: Pick<AgentEnv, 'CREDENTIAL_KEK_V1'>,
  request: unknown,
): Promise<CredentialMetadata> {
  const input = v.safeParse(finishSchema, request)
  if (!input.success) throw new TypeError('Invalid subscription login')
  const pending = await unsealPending(input.output.login, env.CREDENTIAL_KEK_V1)
  const { requestId } = pending
  await forgetExpiredSubscriptionLogins(call.db, call.now)
  const deadline = Date.now() + WAIT_MS
  for (;;) {
    const registered = await registeredCredential(call, requestId)
    if (registered) return registered
    const login = await findSubscriptionLogin(call.db, requestId)
    if (login?.sealedCredential) {
      const text = await unseal(
        login.sealedCredential,
        credentialContext(requestId),
        env.CREDENTIAL_KEK_V1,
      )
      let kept
      try {
        kept = v.parse(keptSchema, JSON.parse(text))
      } catch {
        throw failed('invalid_login')
      }
      return register(call, env, pending, kept, input.output.expectedCredentialId)
    }
    if (
      login?.abandonedAt != null ||
      (login?.exchangeStartedAt != null && login.claimedAt <= Date.now() - CLAIM_MS)
    )
      throw failed('sign_in_again')
    if (pending.expiresAt <= Date.now()) throw failed('expired')
    const code = authorization(input.output.callbackUrl, pending)
    const claim = { claimId: crypto.randomUUID(), claimedAt: Date.now() }
    const claimed = await claimSubscriptionLogin(call.db, {
      requestId,
      ...claim,
      staleBefore: claim.claimedAt - CLAIM_MS,
      keepUntil: pending.expiresAt + KEEP_MS,
    })
    if (claimed) {
      const finished = await finishClaimed(
        call,
        env,
        pending,
        code,
        claim,
        input.output.expectedCredentialId,
      )
      if (finished) return finished
    }
    if (Date.now() >= deadline) throw failed('in_progress')
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
}
