import type { ManagementDb } from '../../control-plane/db.ts'
import { prepareQuery, runChanges } from '../../lib/reylo.ts'
import { guardMcpRevision } from '../registration/catalog.repository.ts'
import { queries } from './queries/index.ts'

export async function findMcpOAuthClient(
  db: ManagementDb,
  serverId: string,
  issuer: string,
  redirectUri: string,
) {
  return (await queries.getMcpOauthClient.run(db, { serverId, issuer, redirectUri })) ?? undefined
}

export function upsertMcpOAuthClientStatement(
  db: ManagementDb,
  params: {
    registrationId: string
    serverId: string
    issuer: string
    redirectUri: string
    metadataJson: string
    secretId: string | null
    createdAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertMcpOauthClientUpsert, params)
}

export async function insertMcpOAuthClientRegistering(
  db: ManagementDb,
  params: {
    revision: number
    registrationId: string
    serverId: string
    issuer: string
    redirectUri: string
    createdAt: number
  },
): Promise<void> {
  await db.batch([
    guardMcpRevision(db, params),
    prepareQuery(db, queries.insertMcpOauthClientRegistering, params),
  ])
}

export async function deleteRegisteringMcpOAuthClient(db: ManagementDb, registrationId: string) {
  await queries.deleteRegisteringMcpOauthClient.run(db, { registrationId })
}

export function updateMcpOAuthClientReadyStatement(
  db: ManagementDb,
  params: { metadataJson: string; secretId: string | null; registrationId: string },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateMcpOauthClientReady, params)
}

export async function markMcpOAuthClientFailed(
  db: ManagementDb,
  registrationId: string,
): Promise<number> {
  return runChanges(db, queries.updateMcpOauthClientFailed, { registrationId })
}

export function insertMcpOAuthTransactionStatement(
  db: ManagementDb,
  params: {
    requestId: string | null
    transactionId: string
    serverId: string
    serverRevision: number
    stateDigest: string
    browserDigest: string
    bindingJson: string
    verifierId: string
    expiresAt: number
    createdAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertMcpOauthTransaction, params)
}

export async function findPendingMcpOAuthTransaction(
  db: ManagementDb,
  stateDigest: string,
  browserDigest: string,
  now: number,
) {
  return (
    (await queries.getMcpOauthTransactionPending.run(db, { stateDigest, browserDigest, now })) ??
    undefined
  )
}

export async function findCompletedMcpOAuthResult(db: ManagementDb, transactionId: string) {
  return (await queries.getCompletedMcpOauthResult.run(db, { transactionId })) ?? undefined
}

export async function claimMcpOAuthTransaction(
  db: ManagementDb,
  transactionId: string,
  status: string,
): Promise<number> {
  return runChanges(db, queries.updateClaimMcpOauthTransaction, {
    status,
    transactionId,
    now: Date.now(),
  })
}

export function completeMcpOAuthTransactionStatement(
  db: ManagementDb,
  credentialId: string,
  transactionId: string,
): D1PreparedStatement {
  return prepareQuery(db, queries.updateCompleteMcpOauthTransaction, {
    credentialId,
    transactionId,
  })
}

export function failMcpOAuthTransactionStatement(
  db: ManagementDb,
  transactionId: string,
): D1PreparedStatement {
  return prepareQuery(db, queries.updateFailMcpOauthTransaction, { transactionId })
}

export async function listExpiredMcpOAuthTransactions(db: ManagementDb, now: number) {
  return queries.listExpiredMcpOauthTransactions.run(db, { now })
}

export function expireMcpOAuthTransactionStatement(
  db: ManagementDb,
  transactionId: string,
): D1PreparedStatement {
  return prepareQuery(db, queries.updateExpireMcpOauthTransaction, { transactionId })
}

export async function listMcpOAuthTransactionsByServer(db: ManagementDb, serverId: string) {
  return queries.listMcpOauthTransactionsByServer.run(db, { serverId })
}

export async function attachMcpRequest(
  db: ManagementDb,
  credentialId: string,
  requestId: string,
  now: number,
): Promise<number> {
  return runChanges(db, queries.updateAttachMcpRequest, { credentialId, requestId, now })
}
