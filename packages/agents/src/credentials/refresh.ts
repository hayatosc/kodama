/**
 * ChatGPT refresh grant: RFC 6749 §§5.1, 5.2, 6 and Pi's resource-scoped public-client request.
 * Provider error details never escape this boundary.
 * @see docs/credentials.md — OAuth refresh contract
 * @module
 */
import type { OAuthCredential } from '@earendil-works/pi-ai'
import * as v from 'valibot'
import { oauthTokenExpiry } from '../lib/oauth-token-expiry.ts'

/** Maximum network time to reserve inside the provider lease before starting rotation. */
export const REFRESH_TIMEOUT_MS = 10_000

const tokenString = v.pipe(
  v.string(),
  v.check((value) => value.trim().length >= 8),
)
const tokenSchema = v.object({
  access_token: tokenString,
  token_type: v.pipe(
    v.string(),
    v.check((value) => value.toLowerCase() === 'bearer'),
  ),
  refresh_token: v.optional(tokenString),
  expires_in: v.pipe(
    v.number(),
    v.finite(),
    v.check((value) => value > 0),
  ),
  scope: v.optional(v.string()),
})
const rejectionSchema = v.object({
  error: v.union([v.string(), v.object({ code: v.string() })]),
})
const permanentErrors = new Set([
  // RFC 6749 §5.2: retrying the same client/request/grant cannot repair these failures.
  'invalid_request',
  'invalid_client',
  'invalid_grant',
  'unauthorized_client',
  'unsupported_grant_type',
  'invalid_scope',
  // OpenAI Errors and recovery — Refresh errors.
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_reused',
  'refresh_token_expired',
  'refresh_token_invalidated',
])

/** Internal failure marker: the lease owner must persist needs_reauth before surfacing the state. */
export const REFRESH_REJECTED = 'credential_refresh_rejected'

/** Keep refresh inside the vault lease, including Pi's five-minute preemptive auth window. */
export function refreshDue(credential: OAuthCredential, now: number, minValidityMs = 0): boolean {
  return credential.expires <= now + Math.max(5 * 60_000, minValidityMs)
}

/**
 * Refresh the direct ChatGPT OAuth credential without falling back to a legacy client or provider.
 * The caller must hold the row lease. Network work is bounded below its thirty-second lifetime.
 * @throws {@link Error} With REFRESH_REJECTED for terminal reauthentication failures, otherwise a safe retryable error.
 */
export async function refreshChatGPT(
  credential: OAuthCredential,
  now: () => number,
): Promise<OAuthCredential> {
  if (typeof credential.clientId !== 'string' || !credential.clientId.trim())
    throw new Error(REFRESH_REJECTED)
  // A settled refresh must not keep the object alive until an uncancellable timeout fires.
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), REFRESH_TIMEOUT_MS)
  let response: Response
  let body: unknown
  try {
    try {
      response = await fetch('https://auth.openai.com/api/accounts/oauth/token', {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: credential.clientId,
          refresh_token: credential.refresh,
          resource: 'https://api.openai.com/v1',
        }),
        signal: timeout.signal,
        redirect: 'manual',
      })
    } catch {
      throw new Error('credential_unavailable: OAuth refresh request failed')
    }
    try {
      body = response.ok ? await response.json() : await response.json().catch(() => undefined)
    } catch (error) {
      if (error instanceof SyntaxError)
        throw new Error('credential_unavailable: invalid OAuth refresh response')
      throw new Error('credential_unavailable: OAuth refresh request failed')
    }
  } finally {
    clearTimeout(timer)
  }
  if (!response.ok) {
    const parsed = v.safeParse(rejectionSchema, body)
    const code = parsed.success
      ? typeof parsed.output.error === 'string'
        ? parsed.output.error
        : parsed.output.error.code
      : undefined
    if (
      response.status >= 400 &&
      response.status < 500 &&
      response.status !== 429 &&
      (response.status === 401 || (code && permanentErrors.has(code)))
    )
      throw new Error(REFRESH_REJECTED)
    throw new Error('credential_unavailable: OAuth refresh temporarily unavailable')
  }
  const parsed = v.safeParse(tokenSchema, body)
  if (response.status !== 200 || !parsed.success)
    throw new Error('credential_unavailable: invalid OAuth refresh response')
  const token = parsed.output
  // Match Pi's login payload: keep three minutes of clock/network margin.
  const expires = oauthTokenExpiry(now(), token.expires_in, 3 * 60_000)
  if (expires === undefined)
    throw new Error('credential_unavailable: invalid OAuth refresh response')
  const scopes = token.scope === undefined ? credential.scopes : token.scope.trim().split(/\s+/)
  if (!Array.isArray(scopes) || !scopes.includes('chatgpt.tokens.use.direct'))
    throw new Error(REFRESH_REJECTED)
  return {
    ...credential,
    access: token.access_token,
    refresh: token.refresh_token ?? credential.refresh,
    expires,
    scopes,
  }
}
