import * as v from 'valibot'
import { SEAL_INFO, unseal } from './login-seal.ts'
import { ExpectedCredentialIdSchema } from './management.ts'

export const ISSUER = 'https://auth.openai.com'
export const AUTHORIZE_URL = `${ISSUER}/api/accounts/authorize`
export const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`
export const RESOURCE = 'https://api.openai.com/v1'
export const DYNAMIC_CLIENT = 'dynamic_agent_client'
export const REDIRECT_URI = 'http://127.0.0.1:1455/auth/callback'
export const DIRECT_SCOPE = 'chatgpt.tokens.use.direct'
export const SCOPE = `openid profile email offline_access resource.invoke ${DIRECT_SCOPE}`
export const LOGIN_TTL_MS = 15 * 60_000
export const KEEP_MS = 60 * 60_000
export const EXCHANGE_MS = 15_000
export const CLAIM_MS = 30_000
export const KEEP_ATTEMPTS = 3
export const RELEASE_ATTEMPTS = 3
export const WAIT_MS = 25_000
export const POLL_MS = 500

export const pendingSchema = v.strictObject({
  provider: v.literal('openai'),
  requestId: v.string(),
  state: v.string(),
  verifier: v.string(),
  nonce: v.string(),
  clientId: v.optional(v.string()),
  expiresAt: v.number(),
})

export type PendingLogin = v.InferOutput<typeof pendingSchema>

export const finishSchema = v.strictObject({
  expectedCredentialId: ExpectedCredentialIdSchema,
  login: v.pipe(v.string(), v.maxLength(8192)),
  callbackUrl: v.pipe(v.string(), v.maxLength(8192)),
})

export const keptSchema = v.strictObject({
  secret: v.string(),
  clientId: v.string(),
})

export function failed(category: string): Error {
  return new Error(`credential_login: ${category}`)
}

export async function readSealedLogin(login: string, kek: string): Promise<unknown> {
  const text = await unseal(login, SEAL_INFO, kek)
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed
  } catch {
    throw failed('invalid_login')
  }
}

export async function unsealPending(login: string, kek: string): Promise<PendingLogin> {
  const text = await unseal(login, SEAL_INFO, kek)
  try {
    return v.parse(pendingSchema, JSON.parse(text))
  } catch {
    throw failed('invalid_login')
  }
}

export const credentialContext = (requestId: string) => `${SEAL_INFO}:credential:${requestId}`
