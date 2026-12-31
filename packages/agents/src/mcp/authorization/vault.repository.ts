import type { ManagementDb } from '../../control-plane/db.ts'
import { parseCredentialRow } from '../../credentials/vault.repository.ts'
import type { CredentialRow } from '../../credentials/vault.repository.ts'
import { prepareQuery, runChanges } from '../../lib/reylo.ts'
import { queries } from './queries/index.ts'

export function insertMcpCredentialStatement(
  db: ManagementDb,
  params: {
    credentialId: string
    kind: string
    provider: string
    revision: number
    ciphertext: string
    iv: string
    wrappedDek: string
    wrapIv: string
    fingerprint: string
    createdAt: number
    expiresAt: number | null
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertMcpCredential, params)
}

export async function findMcpSecret(
  db: ManagementDb,
  credentialId: string,
  serverId: string,
): Promise<CredentialRow | undefined> {
  const row = await queries.getMcpSecret.run(db, { credentialId, serverId })
  return row === null ? undefined : parseCredentialRow(row)
}

export async function findActiveMcpSecret(
  db: ManagementDb,
  secret: { serverId: string; kind: string; fingerprint: string },
): Promise<string | undefined> {
  return (await queries.getActiveMcpSecret.run(db, secret))?.credentialId
}

export async function findMcpAgentGrant(db: ManagementDb, agentId: string, credentialId: string) {
  return (await queries.getMcpAgentGrant.run(db, { agentId, credentialId })) ?? undefined
}

export function getMcpRevocableTokenStatement(
  db: ManagementDb,
  credentialId: string,
  revision: number,
): D1PreparedStatement {
  return prepareQuery(db, queries.getMcpRevocableToken, { credentialId, revision })
}

export function eraseMcpSecretStatement(
  db: ManagementDb,
  credentialId: string,
  now: number,
): D1PreparedStatement {
  return prepareQuery(db, queries.updateEraseMcpSecret, { credentialId, now })
}

export async function eraseMcpSecretRow(
  db: ManagementDb,
  credentialId: string,
  now: number,
): Promise<void> {
  await queries.updateEraseMcpSecret.run(db, { credentialId, now })
}

export function deleteMcpAssignmentsByCredentialStatement(
  db: ManagementDb,
  credentialId: string,
): D1PreparedStatement {
  return prepareQuery(db, queries.deleteMcpAssignmentsByCredential, { credentialId })
}

export function deleteCredentialGrantsByCredentialStatement(
  db: ManagementDb,
  credentialId: string,
): D1PreparedStatement {
  return prepareQuery(db, queries.deleteCredentialGrantsByCredential, { credentialId })
}

export async function markMcpCredentialsStaleLease(
  db: ManagementDb,
  credentialId: string,
  revision: number,
  leaseId: string,
): Promise<void> {
  await queries.updateMarkMcpCredentialsStaleLease.run(db, { credentialId, revision, leaseId })
}

export async function claimMcpCredentialLease(
  db: ManagementDb,
  params: { leaseId: string; leaseExpiresAt: number; credentialId: string; revision: number },
): Promise<number> {
  return runChanges(db, queries.updateClaimMcpCredentialLease, params)
}

export async function saveMcpCredentialRefresh(
  db: ManagementDb,
  params: {
    ciphertext: string
    iv: string
    wrappedDek: string
    wrapIv: string
    nextRevision: number
    expiresAt: number | null
    fingerprint: string
    credentialId: string
    revision: number
    leaseId: string
  },
): Promise<number> {
  return runChanges(db, queries.updateSaveMcpCredentialRefresh, params)
}

export async function markMcpCredentialNeedsReauth(
  db: ManagementDb,
  params: { reason: string; credentialId: string; revision: number; leaseId: string },
): Promise<void> {
  await queries.updateMarkMcpCredentialNeedsReauth.run(db, params)
}

export async function markMcpAuthFailure(
  db: ManagementDb,
  params: { reason: string; credentialId: string; serverId: string; revision: number },
): Promise<void> {
  await queries.updateMarkMcpAuthFailure.run(db, params)
}

export async function listMcpServerCredentials(db: ManagementDb, serverId: string) {
  return queries.listMcpServerCredentials.run(db, { serverId })
}
