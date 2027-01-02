import { queries } from '../queries/index.ts'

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

export function deleteNotificationBySeq(sql: SqlStorage, params: { seq: number }) {
  return queries.deleteNotificationBySeq.runSync(sql, params)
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

export function listAllArtifacts(sql: SqlStorage) {
  return queries.listAllArtifacts.runSync(sql)
}

export function listAllContactReceipts(sql: SqlStorage) {
  return queries.listAllContactReceipts.runSync(sql)
}

export function listAllContactRequests(sql: SqlStorage) {
  return queries.listAllContactRequests.runSync(sql)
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

export function listAllScheduledOccurrences(sql: SqlStorage) {
  return queries.listAllScheduledOccurrences.runSync(sql)
}

export function listAllScheduledTasks(sql: SqlStorage) {
  return queries.listAllScheduledTasks.runSync(sql)
}

export function listAllUsage(sql: SqlStorage) {
  return queries.listAllUsage.runSync(sql)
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
