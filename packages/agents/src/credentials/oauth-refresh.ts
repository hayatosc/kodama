/**
 * Refresh every Pi subscription Pi 1.10.0 can issue, under the vault lease. Provider bodies never
 * leave this module. OpenAI ChatGPT keeps its own refresh in `refresh.ts`.
 *
 * @module
 */
import type { OAuthCredential } from '@earendil-works/pi-ai'
import { GITHUB_COPILOT_MODELS } from '@earendil-works/pi-ai/providers/github-copilot.models'
import { isRecord } from '../lib/record.ts'
import { REFRESH_REJECTED, refreshChatGPT } from './refresh.ts'

const REQUEST_MS = 10_000
const ANTHROPIC_CLIENT_ID = atob('OWQxYzI1MGEtZTYxYi00NGQ5LTg4ZWQtNTk0NGQxOTYyZjVl')
const ANTHROPIC_TOKEN_URL = 'https://platform.claude.com/v1/oauth/token'
const CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'
const CODEX_TOKEN_URL = 'https://auth.openai.com/oauth/token'
const CODEX_CLAIM = 'https://api.openai.com/auth'
const KIMI_CLIENT_ID = '17e5f671-d194-4dfb-9706-5516cb48c098'
const KIMI_TOKEN_URL = 'https://auth.kimi.com/api/oauth/token'
const META_MINT_URL = 'https://api.meta.ai/muse-code/key'
const XAI_CLIENT_ID = 'b1a00492-073a-47ea-816f-4c329264a828'
const XAI_TOKEN_URL = 'https://auth.x.ai/oauth2/token'
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const RADIUS_CLIENT_ID = 'pi-gateway'

const permanent = new Set([
  'invalid_request',
  'invalid_client',
  'invalid_grant',
  'unauthorized_client',
  'unsupported_grant_type',
  'invalid_scope',
  'invalid_refresh_token',
  'access_denied',
])

type Json = Record<string, unknown>

function transient(
  message = 'credential_unavailable: OAuth refresh temporarily unavailable',
): Error {
  return new Error(message)
}

function rejected(): Error {
  return new Error(REFRESH_REJECTED)
}

function malformed(): Error {
  return new Error('credential_unavailable: invalid OAuth refresh response')
}

function errorCode(body: Json | undefined): string | undefined {
  const error = body?.error
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code
    if (typeof code === 'string') return code
  }
  return undefined
}

async function readBody(response: Response): Promise<Json | undefined> {
  try {
    const parsed: unknown = await response.json()
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/** POST form or JSON. Network failures and 429/5xx are retryable; known OAuth errors are terminal. */
export async function postOAuth(
  url: string,
  body: string,
  contentType: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: Json }> {
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': contentType, ...headers },
      body,
      signal: AbortSignal.timeout(REQUEST_MS),
      redirect: 'manual',
    })
  } catch {
    throw transient('credential_unavailable: OAuth refresh request failed')
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel()
    throw malformed()
  }
  const json = await readBody(response)
  if (response.status === 429 || response.status >= 500) throw transient()
  if (!response.ok) {
    const code = errorCode(json)
    if (response.status === 401 || (code !== undefined && permanent.has(code))) throw rejected()
    if (response.status >= 400 && response.status < 500) throw transient()
    throw malformed()
  }
  if (response.status !== 200 || json === undefined) throw malformed()
  return { status: response.status, json }
}

function tokenFields(
  json: Json,
  now: number,
  previousRefresh: string,
  marginMs: number,
): { access: string; refresh: string; expires: number } {
  const access = json.access_token
  const expiresIn = json.expires_in
  const refresh = json.refresh_token
  if (typeof access !== 'string' || access.trim().length < 8) throw malformed()
  if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0)
    throw malformed()
  const nextRefresh =
    refresh === undefined
      ? previousRefresh
      : typeof refresh === 'string' && refresh.trim().length >= 8
        ? refresh
        : undefined
  if (nextRefresh === undefined) throw malformed()
  const expires = now + expiresIn * 1000 - marginMs
  if (!Number.isFinite(expires)) throw malformed()
  return { access, refresh: nextRefresh, expires }
}

function requireString(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw rejected()
  return value
}

async function refreshAnthropic(
  credential: OAuthCredential,
  now: number,
): Promise<OAuthCredential> {
  const { json } = await postOAuth(
    ANTHROPIC_TOKEN_URL,
    JSON.stringify({
      grant_type: 'refresh_token',
      client_id: ANTHROPIC_CLIENT_ID,
      refresh_token: credential.refresh,
    }),
    'application/json',
  )
  const next = tokenFields(json, now, credential.refresh, 5 * 60_000)
  return { ...credential, ...next }
}

function accountId(access: string): string {
  const part = access.split('.')[1]
  if (!part) throw malformed()
  try {
    const payload: unknown = JSON.parse(new TextDecoder().decode(fromBase64(part)))
    if (!isRecord(payload)) throw malformed()
    const auth = payload[CODEX_CLAIM]
    const id =
      typeof auth === 'object' && auth !== null && 'chatgpt_account_id' in auth
        ? auth.chatgpt_account_id
        : undefined
    if (typeof id !== 'string' || !id) throw malformed()
    return id
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('credential_unavailable')) throw error
    throw malformed()
  }
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/')
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0))
}

async function refreshCodex(credential: OAuthCredential, now: number): Promise<OAuthCredential> {
  const { json } = await postOAuth(
    CODEX_TOKEN_URL,
    new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: credential.refresh,
      client_id: CODEX_CLIENT_ID,
    }).toString(),
    'application/x-www-form-urlencoded',
  )
  const next = tokenFields(json, now, credential.refresh, 0)
  return { ...credential, ...next, accountId: accountId(next.access) }
}

const COPILOT_HEADERS = {
  'User-Agent': 'GitHubCopilotChat/0.35.0',
  'Editor-Version': 'vscode/1.107.0',
  'Editor-Plugin-Version': 'copilot-chat/0.35.0',
  'Copilot-Integration-Id': 'vscode-chat',
}
const COPILOT_API_VERSION = '2026-06-01'
const INDIVIDUAL_COPILOT = 'https://api.individual.githubcopilot.com'

function copilotDomain(credential: OAuthCredential): string {
  const domain = credential.enterpriseUrl
  return typeof domain === 'string' && domain.trim() ? domain.trim() : 'github.com'
}

function enterpriseOf(credential: OAuthCredential): string | undefined {
  const domain = credential.enterpriseUrl
  return typeof domain === 'string' && domain.trim() ? domain.trim() : undefined
}

function copilotBaseUrl(token: string, enterprise: string | undefined): string {
  const proxy = /proxy-ep=([^;]+)/.exec(token)?.[1]
  if (proxy) return `https://${proxy.replace(/^proxy\./, 'api.')}`
  if (enterprise) return `https://copilot-api.${enterprise}`
  return INDIVIDUAL_COPILOT
}

interface AccountModel {
  id: string
  type: unknown
  pickerEnabled: boolean
  policyState: unknown
}

function accountModels(raw: Json | undefined): AccountModel[] | undefined {
  if (!raw || !Array.isArray(raw.data)) return undefined
  const models: AccountModel[] = []
  for (const item of raw.data) {
    if (!isRecord(item) || typeof item.id !== 'string') continue
    const capabilities = isRecord(item.capabilities) ? item.capabilities : undefined
    const supports =
      capabilities && isRecord(capabilities.supports) ? capabilities.supports : undefined
    if (supports?.tool_calls === false) continue
    const policy = isRecord(item.policy) ? item.policy : undefined
    models.push({
      id: item.id,
      type: capabilities?.type,
      pickerEnabled: item.model_picker_enabled === true,
      policyState: policy?.state,
    })
  }
  return models
}

export type GithubModelsResult =
  | { ok: true; availableModelIds: string[]; availableClassifierModelIds: string[] }
  | { ok: false; category: 'network' | 'invalid_token_response' | 'authorization_rejected' }

function githubModelsError(
  category: 'network' | 'invalid_token_response' | 'authorization_rejected',
): Error {
  if (category === 'authorization_rejected') return rejected()
  if (category === 'network') return transient()
  return malformed()
}

/**
 * Read the account's Copilot catalog. Login enables policy-gated models (Claude, Grok) before
 * recording them. Refresh does the same only when an older credential never recorded the list.
 */
export async function githubCopilotModels(
  access: string,
  enterprise: string | undefined,
  enablePolicy: boolean,
): Promise<GithubModelsResult> {
  const baseUrl = copilotBaseUrl(access, enterprise)
  let response: Response
  try {
    response = await fetch(`${baseUrl}/models`, {
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${access}`,
        ...COPILOT_HEADERS,
        'X-GitHub-Api-Version': COPILOT_API_VERSION,
      },
      signal: AbortSignal.timeout(REQUEST_MS),
      redirect: 'manual',
    })
  } catch {
    return { ok: false, category: 'network' }
  }
  if (response.status === 401 || response.status === 403)
    return { ok: false, category: 'authorization_rejected' }
  if (response.status === 429 || response.status >= 500) return { ok: false, category: 'network' }
  const models = accountModels(await readBody(response))
  if (!response.ok || !models) return { ok: false, category: 'invalid_token_response' }
  const allowPolicyFallback = baseUrl === INDIVIDUAL_COPILOT
  const classifierModelIds = models
    .filter((model) => model.type === 'decisions' && model.policyState !== 'disabled')
    .map((model) => model.id)
  const pickerModelIds = models
    .filter((model) => model.pickerEnabled && model.policyState !== 'disabled')
    .map((model) => model.id)
  const usePolicyFallback = allowPolicyFallback && pickerModelIds.length === 0
  const availableModelIds =
    pickerModelIds.length > 0 || !allowPolicyFallback
      ? pickerModelIds
      : models.filter((model) => model.policyState === 'enabled').map((model) => model.id)
  const policyModelIds = enablePolicy
    ? models
        .filter(
          (model) =>
            model.policyState === 'unconfigured' &&
            Object.hasOwn(GITHUB_COPILOT_MODELS, model.id) &&
            (model.pickerEnabled || usePolicyFallback),
        )
        .map((model) => model.id)
    : []
  const enabled: string[] = []
  for (const id of policyModelIds) {
    const posted = await enableCopilotModel(access, id, baseUrl)
    if (posted === 'rate_limited') return { ok: false, category: 'network' }
    if (posted === 'enabled') enabled.push(id)
  }
  return {
    ok: true,
    availableModelIds: [...new Set([...availableModelIds, ...enabled])],
    availableClassifierModelIds: classifierModelIds,
  }
}

async function enableCopilotModel(
  token: string,
  modelId: string,
  baseUrl: string,
): Promise<'enabled' | 'skipped' | 'rate_limited'> {
  let response: Response
  try {
    response = await fetch(`${baseUrl}/models/${modelId}/policy`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        ...COPILOT_HEADERS,
        'openai-intent': 'chat-policy',
        'x-interaction-type': 'chat-policy',
      },
      body: JSON.stringify({ state: 'enabled' }),
      signal: AbortSignal.timeout(REQUEST_MS),
      redirect: 'manual',
    })
  } catch {
    return 'skipped'
  }
  if (response.status === 429) return 'rate_limited'
  return response.ok ? 'enabled' : 'skipped'
}

async function refreshGitHub(credential: OAuthCredential): Promise<OAuthCredential> {
  const domain = copilotDomain(credential)
  let response: Response
  try {
    response = await fetch(`https://api.${domain}/copilot_internal/v2/token`, {
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${credential.refresh}`,
        ...COPILOT_HEADERS,
      },
      signal: AbortSignal.timeout(REQUEST_MS),
      redirect: 'manual',
    })
  } catch {
    throw transient('credential_unavailable: OAuth refresh request failed')
  }
  const json = await readBody(response)
  if (response.status === 401 || response.status === 403) throw rejected()
  if (response.status === 429 || response.status >= 500) throw transient()
  if (response.status !== 200 || json === undefined) throw malformed()
  const token = json.token
  const expiresAt = json.expires_at
  if (typeof token !== 'string' || token.trim().length < 8) throw malformed()
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) throw malformed()
  const next = { ...credential, access: token, expires: expiresAt * 1000 - 5 * 60_000 }
  if (Array.isArray(credential.availableModelIds)) return next
  const models = await githubCopilotModels(token, enterpriseOf(credential), true)
  if (!models.ok) throw githubModelsError(models.category)
  return {
    ...next,
    availableModelIds: models.availableModelIds,
    availableClassifierModelIds: models.availableClassifierModelIds,
  }
}

async function refreshKimi(credential: OAuthCredential, now: number): Promise<OAuthCredential> {
  const { json } = await postOAuth(
    KIMI_TOKEN_URL,
    new URLSearchParams({
      client_id: KIMI_CLIENT_ID,
      grant_type: 'refresh_token',
      refresh_token: credential.refresh,
    }).toString(),
    'application/x-www-form-urlencoded',
  )
  return { ...credential, ...tokenFields(json, now, credential.refresh, 0) }
}

async function refreshMeta(credential: OAuthCredential, now: number): Promise<OAuthCredential> {
  let response: Response
  try {
    response = await fetch(META_MINT_URL, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${credential.refresh}`,
        'content-type': 'application/json',
        'x-api-version': '1.0.0',
      },
      body: '{}',
      signal: AbortSignal.timeout(REQUEST_MS),
      redirect: 'manual',
    })
  } catch {
    throw transient('credential_unavailable: OAuth refresh request failed')
  }
  const json = await readBody(response)
  if (response.status === 401 || response.status === 403) throw rejected()
  if (response.status === 429 || response.status >= 500) throw transient()
  const apiKey = json?.api_key
  if (response.status !== 200 || typeof apiKey !== 'string' || apiKey.trim().length < 8)
    throw malformed()
  return { ...credential, access: apiKey, expires: now + 24 * 60 * 60_000 }
}

async function refreshXai(credential: OAuthCredential, now: number): Promise<OAuthCredential> {
  const { json } = await postOAuth(
    XAI_TOKEN_URL,
    new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: XAI_CLIENT_ID,
      refresh_token: credential.refresh,
    }).toString(),
    'application/x-www-form-urlencoded',
  )
  return { ...credential, ...tokenFields(json, now, credential.refresh, 5 * 60_000) }
}

export interface DpopKey {
  kty: string
  crv: string
  x: string
  y: string
  d: string
}

function dpopKey(credential: OAuthCredential): DpopKey {
  const key = credential.dpopKey
  if (!isRecord(key)) throw rejected()
  const kty = key.kty
  const crv = key.crv
  const x = key.x
  const y = key.y
  const d = key.d
  if (
    typeof kty !== 'string' ||
    typeof crv !== 'string' ||
    typeof x !== 'string' ||
    typeof y !== 'string' ||
    typeof d !== 'string' ||
    !kty ||
    !crv ||
    !x ||
    !y ||
    !d
  )
    throw rejected()
  return { kty, crv, x, y, d }
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}

/** A DPoP proof for Google's token endpoint. The signature is raw R||S, which Google requires. */
export async function googleDpopProof(
  key: DpopKey,
  claims: Record<string, unknown>,
): Promise<string> {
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

export async function createDpopKey(): Promise<DpopKey> {
  const generated = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
  ])
  if (!('privateKey' in generated)) throw malformed()
  const jwk = await crypto.subtle.exportKey('jwk', generated.privateKey)
  if (jwk instanceof ArrayBuffer || !jwk.kty || !jwk.crv || !jwk.x || !jwk.y || !jwk.d)
    throw malformed()
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }
}

async function googleToken(
  body: URLSearchParams,
  proof: string,
): Promise<{ status: number; json: Json | undefined; nonce?: string; serverTime?: number }> {
  let response: Response
  try {
    response = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
        DPoP: proof,
      },
      body,
      signal: AbortSignal.timeout(REQUEST_MS),
      redirect: 'manual',
    })
  } catch {
    throw transient('credential_unavailable: OAuth refresh request failed')
  }
  const json = await readBody(response)
  const server = Date.parse(response.headers.get('date') ?? '')
  return {
    status: response.status,
    json,
    ...(response.headers.get('dpop-nonce')
      ? { nonce: response.headers.get('dpop-nonce') ?? undefined }
      : {}),
    ...(Number.isNaN(server) ? {} : { serverTime: Math.floor(server / 1000) }),
  }
}

async function refreshGoogle(credential: OAuthCredential, now: number): Promise<OAuthCredential> {
  const key = dpopKey(credential)
  const clientId = requireString(credential.clientId)
  const clientSecret = requireString(credential.clientSecret)
  const claims: Record<string, unknown> = {}
  if (typeof credential.dpopNonce === 'string') claims.nonce = credential.dpopNonce
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: credential.refresh,
    client_id: clientId,
    client_secret: clientSecret,
  })
  let result = await googleToken(
    body,
    await googleDpopProof(key, {
      ...claims,
      jti: base64url(crypto.getRandomValues(new Uint8Array(24))),
    }),
  )
  for (let retry = 0; retry < 2; retry++) {
    const code = errorCode(result.json)
    if (code === 'use_dpop_nonce' && result.nonce && claims.nonce !== result.nonce)
      claims.nonce = result.nonce
    else if (code === 'invalid_dpop_proof' && claims.iat === undefined && result.serverTime)
      claims.iat = result.serverTime
    else break
    result = await googleToken(
      body,
      await googleDpopProof(key, {
        ...claims,
        jti: base64url(crypto.getRandomValues(new Uint8Array(24))),
      }),
    )
  }
  const code = errorCode(result.json)
  if (code === 'invalid_grant' || code === 'unauthorized_client' || result.status === 401)
    throw rejected()
  if (result.status === 429 || result.status >= 500) throw transient()
  const access = result.json?.access_token
  const expiresIn = typeof result.json?.expires_in === 'number' ? result.json.expires_in : 3599
  if (result.status !== 200 || typeof access !== 'string' || access.trim().length < 8)
    throw malformed()
  const dpopNonce = result.nonce ?? (typeof claims.nonce === 'string' ? claims.nonce : undefined)
  return {
    ...credential,
    access,
    expires: now + expiresIn * 1000,
    ...(dpopNonce ? { dpopNonce } : {}),
  }
}

async function refreshRadius(credential: OAuthCredential, now: number): Promise<OAuthCredential> {
  const gateway = requireString(credential.gateway)
  const { json } = await postOAuth(
    new URL('/v1/oauth/token', gateway).toString(),
    new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: RADIUS_CLIENT_ID,
      refresh_token: credential.refresh,
    }).toString(),
    'application/x-www-form-urlencoded',
  )
  return { ...credential, ...tokenFields(json, now, credential.refresh, 60_000) }
}

/**
 * Refresh `credential` the way Pi refreshes that provider. OpenRouter's key does not expire.
 *
 * @throws {@link Error} `credential_refresh_rejected` when the grant is dead, or a retryable
 *   `credential_unavailable:` error otherwise.
 */
export async function refreshOAuth(
  provider: string,
  credential: OAuthCredential,
  now: () => number,
): Promise<OAuthCredential> {
  const at = now()
  switch (provider) {
    case 'openai':
      return refreshChatGPT(credential, now)
    case 'anthropic':
      return refreshAnthropic(credential, at)
    case 'openai-codex':
      return refreshCodex(credential, at)
    case 'github-copilot':
      return refreshGitHub(credential)
    case 'openrouter':
      return credential
    case 'kimi-coding':
      return refreshKimi(credential, at)
    case 'meta':
      return refreshMeta(credential, at)
    case 'xai':
      return refreshXai(credential, at)
    case 'google-ai-ultra':
      return refreshGoogle(credential, at)
    case 'radius':
      return refreshRadius(credential, at)
    default:
      throw new Error('credential_unavailable: unsupported OAuth provider')
  }
}
