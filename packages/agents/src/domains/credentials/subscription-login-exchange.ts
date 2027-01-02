import type { OAuthCredential } from '@earendil-works/pi-ai'
import * as v from 'valibot'
import { oauthTokenExpiry } from '../../shared/oauth-token-expiry.ts'
import { fromBase64url } from './login-seal.ts'
import {
  DIRECT_SCOPE,
  EXCHANGE_MS,
  failed,
  ISSUER,
  REDIRECT_URI,
  RESOURCE,
  TOKEN_URL,
  type PendingLogin,
} from './subscription-login-shared.ts'

const rejectionSchema = v.object({
  error: v.union([v.string(), v.object({ code: v.string() })]),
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

export function authorization(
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

export async function exchange(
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
