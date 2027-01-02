import type { ManagementDb } from '../../domains/registry/db.ts'
import { prepareQuery } from '../../shared/reylo.ts'
import { queries } from '../queries/index.ts'

export function getMcpOauthTransactionById(db: ManagementDb, params: { transactionId: string }) {
  return queries.getMcpOauthTransactionById.run(db, params)
}

export function getUsageIngestionByAgent(db: ManagementDb, params: { agentId: string }) {
  return queries.getUsageIngestionByAgent.run(db, params)
}

export function insertLeasedCredential(
  db: ManagementDb,
  params: {
    credentialId: string
    kind: string
    provider: string
    status: string
    ciphertext?: string | null
    wrappedDek?: string | null
    revision: number
    fingerprint: string
    last4: string
    createdAt: number
    leaseId?: string | null
    leaseExpiresAt?: number | null
  },
) {
  return queries.insertLeasedCredential.run(db, params)
}

export function insertMcpOauthTransactionWithStatus(
  db: ManagementDb,
  params: {
    requestId?: string | null
    transactionId: string
    serverId: string
    serverRevision: number
    stateDigest: string
    browserDigest: string
    bindingJson: string
    verifierId: string
    status: string
    credentialId?: string | null
    expiresAt: number
    createdAt: number
  },
) {
  return queries.insertMcpOauthTransactionWithStatus.run(db, params)
}

export function insertMcpOauthTransactionWithStatusStatement(
  db: ManagementDb,
  params: {
    requestId?: string | null
    transactionId: string
    serverId: string
    serverRevision: number
    stateDigest: string
    browserDigest: string
    bindingJson: string
    verifierId: string
    status: string
    credentialId?: string | null
    expiresAt: number
    createdAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertMcpOauthTransactionWithStatus, params)
}

export function insertMcpRequestWithStatus(
  db: ManagementDb,
  params: {
    requestId: string
    sourceAgentId: string
    conversationId: string
    entryId: number
    submissionId: string
    serverId?: string | null
    serverRevision?: number | null
    credentialId?: string | null
    status: string
    name: string
    notifiedAt?: number | null
    expiresAt: number
    createdAt: number
  },
) {
  return queries.insertMcpRequestWithStatus.run(db, params)
}

export function insertMcpRequestWithStatusStatement(
  db: ManagementDb,
  params: {
    requestId: string
    sourceAgentId: string
    conversationId: string
    entryId: number
    submissionId: string
    serverId?: string | null
    serverRevision?: number | null
    credentialId?: string | null
    status: string
    name: string
    notifiedAt?: number | null
    expiresAt: number
    createdAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertMcpRequestWithStatus, params)
}

export function listAllAgents(db: ManagementDb) {
  return queries.listAllAgents.run(db)
}

export function listAllAuditLog(db: ManagementDb) {
  return queries.listAllAuditLog.run(db)
}

export function listAllConfigVersions(db: ManagementDb) {
  return queries.listAllConfigVersions.run(db)
}

export function listAllCredentials(db: ManagementDb) {
  return queries.listAllCredentials.run(db)
}

export function listAllSystemSettings(db: ManagementDb) {
  return queries.listAllSystemSettings.run(db)
}

export function listAuditByAction(db: ManagementDb, params: { action: string }) {
  return queries.listAuditByAction.run(db, params)
}

export function listAuditByTarget(db: ManagementDb, params: { targetId: string }) {
  return queries.listAuditByTarget.run(db, params)
}

export function listMcpAssignmentsByAgent(db: ManagementDb, params: { agentId: string }) {
  return queries.listMcpAssignmentsByAgent.run(db, params)
}

export function listMcpAssignmentsByAgentServer(
  db: ManagementDb,
  params: { agentId: string; serverId: string },
) {
  return queries.listMcpAssignmentsByAgentServer.run(db, params)
}

export function listMcpProposalsByRequest(db: ManagementDb, params: { requestId: string }) {
  return queries.listMcpProposalsByRequest.run(db, params)
}

export function listMcpRequestsBySourceAgent(db: ManagementDb, params: { sourceAgentId: string }) {
  return queries.listMcpRequestsBySourceAgent.run(db, params)
}

export function listUsageDailyByAgent(db: ManagementDb, params: { chargedAgentId: string }) {
  return queries.listUsageDailyByAgent.run(db, params)
}

export function updateAgentSlug(
  db: ManagementDb,
  params: { slug?: string | null; agentId: string },
) {
  return queries.updateAgentSlug.run(db, params)
}

export function updateAgentPurgeState(
  db: ManagementDb,
  params: { purgeState: string; agentId: string },
) {
  return queries.updateAgentPurgeState.run(db, params)
}

export function updateAgentStatus(db: ManagementDb, params: { status: string; agentId: string }) {
  return queries.updateAgentStatus.run(db, params)
}

export function updateAgentStatusReturning(
  db: ManagementDb,
  params: { status: string; agentId: string },
) {
  return queries.updateAgentStatusReturning.run(db, params)
}

export function updateAgentVersions(
  db: ManagementDb,
  params: { currentVersion: number; appliedVersion: number; agentId: string },
) {
  return queries.updateAgentVersions.run(db, params)
}

export function updateAgentVersionsStatement(
  db: ManagementDb,
  params: { currentVersion: number; appliedVersion: number; agentId: string },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateAgentVersions, params)
}

export function updateClearCredentialEnvelope(
  db: ManagementDb,
  params: { status: string; credentialId: string },
) {
  return queries.updateClearCredentialEnvelope.run(db, params)
}

export function updateConfigVersionModelId(
  db: ManagementDb,
  params: { modelId: string; agentId: string; version: number },
) {
  return queries.updateConfigVersionModelId.run(db, params)
}

export function updateCredentialCiphertext(
  db: ManagementDb,
  params: { ciphertext?: string | null; credentialId: string },
) {
  return queries.updateCredentialCiphertext.run(db, params)
}

export function updateCredentialHealthFields(
  db: ManagementDb,
  params: {
    ciphertext?: string | null
    wrappedDek?: string | null
    lastUsedAt?: number | null
    lastRefreshedAt?: number | null
    refreshFailures: number
    lastRefreshFailureAt?: number | null
    lastRefreshFailureCategory?: string | null
    credentialId: string
  },
) {
  return queries.updateCredentialHealthFields.run(db, params)
}

export function updateCredentialLease(
  db: ManagementDb,
  params: { leaseId?: string | null; leaseExpiresAt?: number | null; credentialId: string },
) {
  return queries.updateCredentialLease.run(db, params)
}

export function updateCredentialStatus(
  db: ManagementDb,
  params: { status: string; credentialId: string },
) {
  return queries.updateCredentialStatus.run(db, params)
}

export function updateLeasedCredentialFields(
  db: ManagementDb,
  params: {
    leaseExpiresAt?: number | null
    revision: number
    status: string
    leaseId?: string | null
    credentialId: string
  },
) {
  return queries.updateLeasedCredentialFields.run(db, params)
}

export function updateMcpOauthTransactionStatus(
  db: ManagementDb,
  params: { status: string; credentialId?: string | null; transactionId: string },
) {
  return queries.updateMcpOauthTransactionStatus.run(db, params)
}

export function updateMcpRequestExpiresAt(
  db: ManagementDb,
  params: { expiresAt: number; requestId: string },
) {
  return queries.updateMcpRequestExpiresAt.run(db, params)
}

export function updateMcpRequestExpiresAtStatement(
  db: ManagementDb,
  params: { expiresAt: number; requestId: string },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateMcpRequestExpiresAt, params)
}

export function updateMcpServerEnabled(
  db: ManagementDb,
  params: { enabled: number; serverId: string },
) {
  return queries.updateMcpServerEnabled.run(db, params)
}

export function updateMcpServerEnabledStatement(
  db: ManagementDb,
  params: { enabled: number; serverId: string },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateMcpServerEnabled, params)
}

export function updateMcpServerRevision(
  db: ManagementDb,
  params: { revision: number; serverId: string },
) {
  return queries.updateMcpServerRevision.run(db, params)
}

export function upsertTestIngestionCaughtUp(db: ManagementDb, params: { at: number }) {
  return queries.upsertTestIngestionCaughtUp.run(db, params)
}
