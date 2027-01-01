import type { ManagementDb } from '../domains/registry/db.ts'
import { prepareQuery } from '../shared/reylo.ts'
import type { MemoryDb } from '../domains/memory/store/db.ts'
import { queries } from './queries/index.ts'

export function insertTestLegacyRecord(
  db: MemoryDb,
  params: { id: string; scope: string; agentId: string; searchVersion: number; updatedAt: number },
) {
  return queries.insertTestLegacyRecord.run(db, params)
}

export async function countAgentSkills(db: MemoryDb, agentId: string): Promise<number> {
  return (await queries.countAgentSkills.run(db, { agentId }))?.count ?? 0
}

export function deleteAllContactRequests(sql: SqlStorage) {
  return queries.deleteAllContactRequests.runSync(sql)
}

export function deleteAllNotifications(sql: SqlStorage) {
  return queries.deleteAllNotifications.runSync(sql)
}

export function deleteAllUsage(sql: SqlStorage) {
  return queries.deleteAllUsage.runSync(sql)
}

export function deleteAlwaysLoaded(sql: SqlStorage) {
  return queries.deleteAlwaysLoaded.runSync(sql)
}

export function deleteMemoryLedgerByRun(db: MemoryDb, params: { runId: string }) {
  return queries.deleteMemoryLedgerByRun.run(db, params)
}

export function deleteNotificationBySeq(sql: SqlStorage, params: { seq: number }) {
  return queries.deleteNotificationBySeq.runSync(sql, params)
}

export function getMcpOauthTransactionById(db: ManagementDb, params: { transactionId: string }) {
  return queries.getMcpOauthTransactionById.run(db, params)
}

export function getUsageIngestionByAgent(db: ManagementDb, params: { agentId: string }) {
  return queries.getUsageIngestionByAgent.run(db, params)
}

export function insertContactRequestRaw(
  sql: SqlStorage,
  params: {
    id: string
    sourceTask: string
    sourceEntry: number
    arguments: string
    targetAgentId: string
    requestId: string
    content: string
    hop: number
    state: string
    retryAt: number
    result?: string | null
    createdAt: number
    settledAt?: number | null
    expiresAt?: number | null
  },
) {
  return queries.insertContactRequestRaw.runSync(sql, params)
}

export function insertDeferredCallRaw(
  sql: SqlStorage,
  params: {
    approvalId: string
    toolName: string
    toolDigest?: string | null
    argumentsJson: string
    reason: string
    sourceTask: string
    state: string
    createdAt: number
    expiresAt: number
    decidedAt?: number | null
  },
) {
  return queries.insertDeferredCallRaw.runSync(sql, params)
}

export function insertFullUsage(
  sql: SqlStorage,
  params: {
    seq: number
    startedAt: number
    finishedAt?: number | null
    chargedAgentId: string
    actorKind: string
    jobId?: string | null
    credentialId?: string | null
    credentialKind?: string | null
    provider: string
    model: string
    responseModel?: string | null
    status: string
    rateLimited: number
    usageState: string
    input?: number | null
    output?: number | null
    cacheRead?: number | null
    cacheWrite?: number | null
    totalTokens?: number | null
    reasoning?: number | null
    cacheWrite1h?: number | null
    inputCost?: number | null
    outputCost?: number | null
    cacheReadCost?: number | null
    cacheWriteCost?: number | null
    totalCost?: number | null
    aggregatedAt?: number | null
  },
) {
  return queries.insertFullUsage.runSync(sql, params)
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

export function insertTestSkills(db: MemoryDb, params: { agentId: string; count: number }) {
  return queries.insertTestSkills.run(db, params)
}

export function listActiveRecordsByScope(db: MemoryDb, params: { scope: string }) {
  return queries.listActiveRecordsByScope.run(db, params)
}

export function listAllAgents(db: ManagementDb) {
  return queries.listAllAgents.run(db)
}

export function listAllArtifacts(sql: SqlStorage) {
  return queries.listAllArtifacts.runSync(sql)
}

export function listAllAuditLog(db: ManagementDb) {
  return queries.listAllAuditLog.run(db)
}

export function listAllConfigVersions(db: ManagementDb) {
  return queries.listAllConfigVersions.run(db)
}

export function listAllContactReceipts(sql: SqlStorage) {
  return queries.listAllContactReceipts.runSync(sql)
}

export function listAllContactRequests(sql: SqlStorage) {
  return queries.listAllContactRequests.runSync(sql)
}

export function listAllCredentials(db: ManagementDb) {
  return queries.listAllCredentials.run(db)
}

export function listAllDeferredCalls(sql: SqlStorage) {
  return queries.listAllDeferredCalls.runSync(sql)
}

export function listAllEventInbox(sql: SqlStorage) {
  return queries.listAllEventInbox.runSync(sql)
}

export function listAllKnownUrls(sql: SqlStorage) {
  return queries.listAllKnownUrls.runSync(sql)
}

export function listAllMemoryJobs(sql: SqlStorage) {
  return queries.listAllMemoryJobs.runSync(sql)
}

export function listAllNotifications(sql: SqlStorage) {
  return queries.listAllNotifications.runSync(sql)
}

export function listAllPruneRuns(sql: SqlStorage) {
  return queries.listAllPruneRuns.runSync(sql)
}

export function listAllRevisionClaims(db: MemoryDb) {
  return queries.listAllRevisionClaims.run(db)
}

export function listAllScheduledOccurrences(sql: SqlStorage) {
  return queries.listAllScheduledOccurrences.runSync(sql)
}

export function listAllScheduledTasks(sql: SqlStorage) {
  return queries.listAllScheduledTasks.runSync(sql)
}

export function listAllSystemSettings(db: ManagementDb) {
  return queries.listAllSystemSettings.run(db)
}

export function listAllUsage(sql: SqlStorage) {
  return queries.listAllUsage.runSync(sql)
}

export function listArchiveSegmentsByAgent(db: MemoryDb, params: { agentId: string }) {
  return queries.listArchiveSegmentsByAgent.run(db, params)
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

export function listMemoryLedgerByAction(db: MemoryDb, params: { action: string }) {
  return queries.listMemoryLedgerByAction.run(db, params)
}

export function listMemoryLedgerByOp(db: MemoryDb, params: { opId: string }) {
  return queries.listMemoryLedgerByOp.run(db, params)
}

export function listMemoryLedgerOrphanRecords(db: MemoryDb) {
  return queries.listMemoryLedgerOrphanRecords.run(db)
}

export function listMemoryLedgerByRun(db: MemoryDb, params: { runId: string }) {
  return queries.listMemoryLedgerByRun.run(db, params)
}

export function listMemoryOpsByIds(db: MemoryDb, params: { opIdsJson: string }) {
  return queries.listMemoryOpsByIds.run(db, params)
}

export function listMemoryRecordsByContent(db: MemoryDb, params: { content: string }) {
  return queries.listMemoryRecordsByContent.run(db, params)
}

export function listMemoryRecordsByScopeUseCount(
  db: MemoryDb,
  params: { scope: string; useCount: number },
) {
  return queries.listMemoryRecordsByScopeUseCount.run(db, params)
}

export function listMemoryTermsByRecord(db: MemoryDb, params: { recordId: string }) {
  return queries.listMemoryTermsByRecord.run(db, params)
}

export function listPiEntryHeads(sql: SqlStorage) {
  return queries.listPiEntryHeads.runSync(sql)
}

export function listPiEntryIds(sql: SqlStorage) {
  return queries.listPiEntryIds.runSync(sql)
}

export function listPiEntryRecords(sql: SqlStorage) {
  return queries.listPiEntryRecords.runSync(sql)
}

export function listScheduledOccurrencesByTask(sql: SqlStorage, params: { taskId: string }) {
  return queries.listScheduledOccurrencesByTask.runSync(sql, params)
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

export function updateAllContactRequestsRetryAt(sql: SqlStorage, params: { retryAt: number }) {
  return queries.updateAllContactRequestsRetryAt.runSync(sql, params)
}

export function updateAllScheduledTasksState(sql: SqlStorage, params: { state: string }) {
  return queries.updateAllScheduledTasksState.runSync(sql, params)
}

export function updateArtifactExpiresAt(
  sql: SqlStorage,
  params: { expiresAt: number; id: string },
) {
  return queries.updateArtifactExpiresAt.runSync(sql, params)
}

export function updateArtifactStorageKey(
  sql: SqlStorage,
  params: { storageKey: string; expiresAt: number; id: string },
) {
  return queries.updateArtifactStorageKey.runSync(sql, params)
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

export function updateContactRequestFailed(
  sql: SqlStorage,
  params: { settledAt?: number | null; id: string },
) {
  return queries.updateContactRequestFailed.runSync(sql, params)
}

export function updateContactRequestsRetryAtDue(
  sql: SqlStorage,
  params: { retryAt: number; id?: string | null },
) {
  return queries.updateContactRequestsRetryAtDue.runSync(sql, params)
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

export function updateMemoryJobCreatedAt(
  sql: SqlStorage,
  params: { createdAt: number; jobId: string },
) {
  return queries.updateMemoryJobCreatedAt.runSync(sql, params)
}

export function updateMemoryJobNotBefore(
  sql: SqlStorage,
  params: { notBefore: number; jobId: string },
) {
  return queries.updateMemoryJobNotBefore.runSync(sql, params)
}

export function updateMemoryJobSettled(
  sql: SqlStorage,
  params: { outcome?: string | null; jobId: string },
) {
  return queries.updateMemoryJobSettled.runSync(sql, params)
}

export function updateMemoryJobStartedAt(
  sql: SqlStorage,
  params: { startedAt?: number | null; jobId: string },
) {
  return queries.updateMemoryJobStartedAt.runSync(sql, params)
}

export function updateMemoryRecordStatus(db: MemoryDb, params: { status: string; id: string }) {
  return queries.updateMemoryRecordStatus.run(db, params)
}

export function updateNotificationsExpiresAt(sql: SqlStorage, params: { expiresAt: number }) {
  return queries.updateNotificationsExpiresAt.runSync(sql, params)
}

export function updateNotificationsReadAt(sql: SqlStorage, params: { readAt?: number | null }) {
  return queries.updateNotificationsReadAt.runSync(sql, params)
}

export function updateReopenRunningMemoryJobRaw(sql: SqlStorage, params: { jobId: string }) {
  return queries.updateReopenRunningMemoryJobRaw.runSync(sql, params)
}

export function updateResetContactReceipts(sql: SqlStorage) {
  return queries.updateResetContactReceipts.runSync(sql)
}

export function updateResetScheduledOccurrencesDispatching(
  sql: SqlStorage,
  params: { retryAt: number },
) {
  return queries.updateResetScheduledOccurrencesDispatching.runSync(sql, params)
}

export function updateScheduledOccurrencesAdmissionAttempts(
  sql: SqlStorage,
  params: { admissionStarted: number | string | boolean; attempts: number },
) {
  return queries.updateScheduledOccurrencesAdmissionAttempts.runSync(sql, params)
}

export function updateScheduledOccurrencesAttemptsRetry(
  sql: SqlStorage,
  params: { attempts: number; retryAt: number },
) {
  return queries.updateScheduledOccurrencesAttemptsRetry.runSync(sql, params)
}

export function updateScheduledOccurrencesRetryAt(sql: SqlStorage, params: { retryAt: number }) {
  return queries.updateScheduledOccurrencesRetryAt.runSync(sql, params)
}

export function updateScheduledOccurrencesState(
  sql: SqlStorage,
  params: { state: string; admissionStarted: number | string | boolean },
) {
  return queries.updateScheduledOccurrencesState.runSync(sql, params)
}

export function updateScheduledTaskHop(
  sql: SqlStorage,
  params: { followupHop: number; id: string },
) {
  return queries.updateScheduledTaskHop.runSync(sql, params)
}

export function updateScheduledTaskHopAndRule(
  sql: SqlStorage,
  params: { followupHop: number; rule: string; nextDue?: number | null; id: string },
) {
  return queries.updateScheduledTaskHopAndRule.runSync(sql, params)
}

export function updateScheduledTaskRule(
  sql: SqlStorage,
  params: { rule: string; nextDue?: number | null; id: string },
) {
  return queries.updateScheduledTaskRule.runSync(sql, params)
}

export function updateSkillLastUsedAt(
  db: MemoryDb,
  params: { lastUsedAt?: number | null; agentId: string; name: string },
) {
  return queries.updateSkillLastUsedAt.run(db, params)
}

export function insertTestLedgerRows(
  db: MemoryDb,
  params: { target: 'record' | 'skill' | 'task'; targetId: string; count: number },
) {
  return queries.insertTestLedgerRows.run(db, params)
}

export function insertTestRevisionClaims(
  db: MemoryDb,
  params: { target: 'record' | 'checkpoint' | 'skill' | 'task'; targetId: string; count: number },
) {
  return queries.insertTestRevisionClaims.run(db, params)
}

export async function countLedgerRows(db: MemoryDb, targetId: string): Promise<number> {
  return (await queries.countLedgerRows.run(db, { targetId }))?.count ?? 0
}

export async function countRevisionClaims(db: MemoryDb, targetId: string): Promise<number> {
  return (await queries.countRevisionClaims.run(db, { targetId }))?.count ?? 0
}

export function upsertTestIngestionCaughtUp(db: ManagementDb, params: { at: number }) {
  return queries.upsertTestIngestionCaughtUp.run(db, params)
}
