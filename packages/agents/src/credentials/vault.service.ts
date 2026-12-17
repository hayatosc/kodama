import type { Credential } from '@earendil-works/pi-ai'
import * as v from 'valibot'
import { credentialFingerprint, encryptCredential } from './encryption.ts'
import type { CredentialIdentity } from './encryption.ts'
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
  access: v.pipe(
    v.string(),
    v.check((value) => value.trim().length >= 8),
  ),
  refresh: v.pipe(
    v.string(),
    v.check((value) => value.trim().length >= 8),
  ),
  expires: v.pipe(v.number(), v.finite()),
})

export function parseCredential(kind: CredentialIdentity['kind'], secret: string) {
  if (kind === 'api_key') return { type: 'api_key', key: secret } satisfies Credential
  if (kind !== 'oauth_subscription') throw new TypeError('credential_unavailable: wrong purpose')
  try {
    const parsed = v.safeParse(oauthSchema, JSON.parse(secret))
    if (parsed.success) return parsed.output
  } catch {}
  throw new TypeError('credential_unavailable: invalid credential payload')
}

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
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
    lastRefreshedAt: row.lastRefreshedAt,
    refreshFailures: row.refreshFailures,
    lastRefreshFailureAt: row.lastRefreshFailureAt,
    lastRefreshFailureCategory: row.lastRefreshFailureCategory,
  }
}

export async function encryptedCredentialRow(
  identity: CredentialIdentity,
  secret: string,
  kek: string,
  now: number,
) {
  if (secret.length < 8 || secret.length > 16384) throw new TypeError('Invalid credential length')
  const value = parseCredential(identity.kind, secret)
  if (
    value.type === 'oauth' &&
    (identity.provider !== 'openai' ||
      typeof value.clientId !== 'string' ||
      !value.clientId.trim() ||
      !Array.isArray(value.scopes) ||
      !value.scopes.includes('chatgpt.tokens.use.direct'))
  )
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
