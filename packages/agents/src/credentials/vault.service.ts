/**
 * Vault service primitives for parsing, formatting metadata, and preparing encrypted inserts.
 *
 * @module
 */
import type { Credential } from '@earendil-works/pi-ai'
import * as v from 'valibot'
import { isRecord } from '../lib/record.ts'
import { credentialFingerprint, encryptCredential } from './encryption.ts'
import type { CredentialIdentity } from './encryption.ts'
import { isOAuthProvider } from './provider-catalog.ts'
import type { CredentialRow } from './vault.repository.ts'
import type { CredentialMetadata } from '../protocol.ts'

export {
  CREDENTIAL_KINDS,
  CREDENTIAL_PURPOSES,
  CREDENTIAL_STATUSES,
  MCP_AUTH_STATES,
  parseCredentialRow,
  REFRESH_FAILURE_CATEGORIES,
} from './vault.repository.ts'
export type { CredentialRow } from './vault.repository.ts'

const oauthSchema = v.looseObject({
  type: v.literal('oauth'),
  // Owner policy: opaque tokens contain at least eight non-padding characters.
  access: v.pipe(
    v.string(),
    v.check((value) => value.trim().length >= 8),
  ),
  refresh: v.pipe(
    v.string(),
    v.check((value) => value === '' || value.trim().length >= 8),
  ),
  expires: v.pipe(v.number(), v.finite()),
})

/** Parse the Pi value for either kind; malformed payload errors never contain the secret. */
export function parseCredential(kind: CredentialIdentity['kind'], secret: string) {
  if (kind === 'api_key') return { type: 'api_key', key: secret } satisfies Credential
  if (kind !== 'oauth_subscription') throw new TypeError('credential_unavailable: wrong purpose')
  try {
    const parsed = v.safeParse(oauthSchema, JSON.parse(secret))
    if (parsed.success) return parsed.output
  } catch {
    /* JSON parser diagnostics can echo secret input. */
  }
  throw new TypeError('credential_unavailable: invalid credential payload')
}

/** A subscription Pi can refresh. OpenRouter's login is a permanent key, so its refresh is empty. */
function usableSubscription(provider: string, value: ReturnType<typeof parseCredential>): boolean {
  if (value.type !== 'oauth') return false
  if (provider === 'openai')
    return (
      typeof value.clientId === 'string' &&
      value.clientId.trim().length > 0 &&
      value.refresh.trim().length >= 8 &&
      Array.isArray(value.scopes) &&
      value.scopes.includes('chatgpt.tokens.use.direct')
    )
  if (!isOAuthProvider(provider) || (provider !== 'openrouter' && value.refresh.trim().length < 8))
    return false
  if (provider === 'google-ai-ultra') {
    const key = value.dpopKey
    const fields =
      isRecord(key) &&
      ['kty', 'crv', 'x', 'y', 'd'].every((field) => typeof key[field] === 'string' && key[field])
    return (
      fields &&
      typeof value.clientId === 'string' &&
      value.clientId.trim().length > 0 &&
      typeof value.clientSecret === 'string' &&
      value.clientSecret.trim().length > 0
    )
  }
  if (provider === 'radius')
    return typeof value.gateway === 'string' && value.gateway.startsWith('https://')
  return true
}

/** Safe outward metadata, intentionally constructed without spreading a stored row. */
export function credentialMetadata(row: CredentialRow): CredentialMetadata {
  return {
    credentialId: row.credentialId,
    kind: row.kind,
    provider: row.provider,
    status: row.status,
    revision: row.revision,
    fingerprint: row.fingerprint,
    last4: row.last4,
    createdAt: row.createdAt,
    // Latest observed selection start from ingestion, not proof of an accepted or billed call.
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
    lastRefreshedAt: row.lastRefreshedAt,
    refreshFailures: row.refreshFailures,
    lastRefreshFailureAt: row.lastRefreshFailureAt,
    lastRefreshFailureCategory: row.lastRefreshFailureCategory,
  }
}

/** Prepare the encrypted row once, before registration checks the provider slot. */
export async function encryptedCredentialRow(
  identity: CredentialIdentity,
  secret: string,
  kek: string,
  now: number,
) {
  if (secret.length < 8 || secret.length > 16384) throw new TypeError('Invalid credential length')
  const value = parseCredential(identity.kind, secret)
  if (value.type === 'oauth' && value.refresh === '' && identity.provider !== 'openrouter')
    throw new TypeError('credential_unavailable: invalid credential payload')
  if (value.type === 'oauth' && !usableSubscription(identity.provider, value))
    throw new TypeError('credential_unavailable: invalid subscription registration')
  const envelope = await encryptCredential(identity, secret, kek)
  const token = value.type === 'api_key' ? value.key : value.access
  return {
    credentialId: identity.credentialId,
    kind: identity.kind,
    purpose: 'model_provider',
    provider: identity.provider,
    status: 'active',
    revision: identity.revision,
    ciphertext: envelope.ciphertext,
    iv: envelope.iv,
    wrappedDek: envelope.wrappedDek,
    wrapIv: envelope.wrapIv,
    fingerprint: await credentialFingerprint(secret, kek),
    last4: token.length >= 16 ? token.slice(-4) : '',
    createdAt: now,
    expiresAt: value.type === 'oauth' ? value.expires : null,
  }
}
