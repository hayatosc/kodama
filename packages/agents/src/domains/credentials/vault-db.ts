import type { ManagementDb } from '../registry/db.ts'
import { parseEnum, parseNullableEnum, prepareQuery, runChanges } from '../../shared/reylo.ts'
import { queries } from './queries/index.ts'

export const CREDENTIAL_KINDS = [
  'api_key',
  'oauth_subscription',
  'mcp_bearer',
  'mcp_oauth',
  'mcp_client',
  'mcp_transaction',
] as const
export const CREDENTIAL_PURPOSES = ['model_provider', 'mcp_server'] as const
export const CREDENTIAL_STATUSES = ['active', 'revoked', 'needs_reauth'] as const
export const MCP_AUTH_STATES = ['reauth_required', 'scope_required', 'outcome_unknown'] as const
export const REFRESH_FAILURE_CATEGORIES = ['rejected', 'transient', 'malformed', 'failed'] as const

export interface CredentialRow {
  credentialId: string
  kind: (typeof CREDENTIAL_KINDS)[number]
  purpose: (typeof CREDENTIAL_PURPOSES)[number]
  provider: string
  status: (typeof CREDENTIAL_STATUSES)[number]
  mcpAuthState: (typeof MCP_AUTH_STATES)[number] | null
  revision: number
  ciphertext: string | null
  iv: string | null
  wrappedDek: string | null
  wrapIv: string | null
  fingerprint: string
  last4: string
  leaseId: string | null
  leaseExpiresAt: number | null
  createdAt: number
  revokedAt: number | null
  lastUsedAt: number | null
  expiresAt: number | null
  lastRefreshedAt: number | null
  refreshFailures: number
  lastRefreshFailureAt: number | null
  lastRefreshFailureCategory: (typeof REFRESH_FAILURE_CATEGORIES)[number] | null
}

export function parseCredentialRow(row: {
  credentialId: string
  kind: string
  purpose: string
  provider: string
  status: string
  mcpAuthState: string | null
  revision: number
  ciphertext: string | null
  iv: string | null
  wrappedDek: string | null
  wrapIv: string | null
  fingerprint: string
  last4: string
  leaseId: string | null
  leaseExpiresAt: number | null
  createdAt: number
  revokedAt: number | null
  lastUsedAt: number | null
  expiresAt: number | null
  lastRefreshedAt: number | null
  refreshFailures: number
  lastRefreshFailureAt: number | null
  lastRefreshFailureCategory: string | null
}): CredentialRow {
  return {
    ...row,
    kind: parseEnum(CREDENTIAL_KINDS, row.kind, 'credential kind'),
    purpose: parseEnum(CREDENTIAL_PURPOSES, row.purpose, 'credential purpose'),
    status: parseEnum(CREDENTIAL_STATUSES, row.status, 'credential status'),
    mcpAuthState: parseNullableEnum(MCP_AUTH_STATES, row.mcpAuthState, 'mcp auth state'),
    lastRefreshFailureCategory: parseNullableEnum(
      REFRESH_FAILURE_CATEGORIES,
      row.lastRefreshFailureCategory,
      'refresh failure category',
    ),
  }
}

export async function findCredentialById(
  db: ManagementDb,
  credentialId: string,
): Promise<CredentialRow | undefined> {
  const row = await queries.getCredentialById.run(db, { credentialId })
  return row === null ? undefined : parseCredentialRow(row)
}

export async function findProviderCredential(
  db: ManagementDb,
  provider: string,
): Promise<CredentialRow | undefined> {
  const row = await queries.getProviderCredential.run(db, { provider })
  return row === null ? undefined : parseCredentialRow(row)
}

export async function listProviderAgents(db: ManagementDb, provider: string) {
  return queries.listProviderAgents.run(db, { provider })
}

export async function listProviderCredentials(db: ManagementDb): Promise<CredentialRow[]> {
  return (await queries.listProviderCredentials.run(db)).map(parseCredentialRow)
}

export function insertCredentialStatement(
  db: ManagementDb,
  params: {
    credentialId: string
    kind: string
    purpose: string
    provider: string
    status: string
    revision: number
    ciphertext: string
    iv: string
    wrappedDek: string
    wrapIv: string
    fingerprint: string
    last4: string
    createdAt: number
    expiresAt: number | null
  },
  requireRevocation = false,
): D1PreparedStatement {
  return prepareQuery(db, queries.insertCredential, {
    ...params,
    requireRevocation: requireRevocation ? 1 : 0,
  })
}

export function registrationAuditStatement(
  db: ManagementDb,
  params: {
    opId: string
    at: number
    source: 'operator' | 'system'
    credentialId: string
    detailJson: string
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertRegistrationAudit, params)
}

export async function claimCredentialLease(
  db: ManagementDb,
  params: { leaseId: string; leaseExpiresAt: number; credentialId: string; now: number },
): Promise<CredentialRow | undefined> {
  const row = await queries.updateClaimCredentialLease.run(db, params)
  return row === null ? undefined : parseCredentialRow(row)
}

export async function releaseCredentialLease(
  db: ManagementDb,
  credentialId: string,
  leaseId: string,
): Promise<void> {
  await queries.updateReleaseCredentialLease.run(db, { credentialId, leaseId })
}

export function releaseUnchangedProviderLease(
  db: ManagementDb,
  params: {
    credentialId: string
    provider: string
    revision: number
    leaseId: string
    now: number
  },
): Promise<number> {
  return runChanges(db, queries.updateReleaseUnchangedProviderLease, params)
}

export function updateCredentialOAuthStatement(
  db: ManagementDb,
  params: {
    ciphertext: string
    iv: string
    wrappedDek: string
    wrapIv: string
    nextRevision: number
    fingerprint: string
    last4: string
    expiresAt: number
    lastRefreshedAt: number
    credentialId: string
    leaseId: string
    expectedRevision: number
    now: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateCredentialModifyOauth, params)
}

export function updateCredentialApiKeyStatement(
  db: ManagementDb,
  params: {
    ciphertext: string
    iv: string
    wrappedDek: string
    wrapIv: string
    nextRevision: number
    fingerprint: string
    last4: string
    credentialId: string
    leaseId: string
    expectedRevision: number
    now: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateCredentialModifyApiKey, params)
}

export function revokeCredentialStatement(
  db: ManagementDb,
  credentialId: string,
  revokedAt: number,
  reviewedAgents?: readonly string[],
): D1PreparedStatement {
  return prepareQuery(db, queries.updateRevokeCredential, {
    credentialId,
    revokedAt,
    reviewedAgents: reviewedAgents ? JSON.stringify(reviewedAgents.toSorted()) : null,
  })
}

export function revocationAuditStatement(
  db: ManagementDb,
  params: { credentialId: string; at: number; source: 'operator' | 'system' },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertRevocationAudit, params)
}

export async function revokeWithCoverage(
  db: ManagementDb,
  provider: string,
  params: { credentialId: string; at: number; source: 'operator' | 'system' },
): Promise<string[] | undefined> {
  const [coverage, update] = await db.batch<{ agentId: string }>([
    prepareQuery(db, queries.listProviderAgents, { provider }),
    revokeCredentialStatement(db, params.credentialId, params.at),
    revocationAuditStatement(db, params),
  ])
  return update?.meta.changes ? coverage?.results.map((row) => row.agentId) : undefined
}

export function revokeProviderCredentialsStatement(
  db: ManagementDb,
  provider: string,
  revokedAt: number,
): D1PreparedStatement {
  return prepareQuery(db, queries.updateRevokeProviderCredentials, { provider, revokedAt })
}
