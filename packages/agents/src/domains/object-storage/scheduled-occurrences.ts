import { EXTENSION_RETENTION_MS } from '../../protocol/maintenance.ts'
import type { LocalDb } from './db.ts'
import { insertNotificationRow } from './notifications.ts'
import { queries } from './queries/index.ts'
import {
  MAX_SCHEDULE_EXECUTIONS,
  parseScheduledOccurrence,
  parseScheduledTask,
  type ScheduledOccurrence,
  type ScheduledTask,
} from './scheduled-tasks-types.ts'

export function scheduledRequestId(taskId: string, nominalAt: number): string {
  return `scheduled:${taskId}:${nominalAt}`
}

export function rekeyOccurrence(db: LocalDb, id: string, newId: string): void {
  queries.updateRekeyScheduledOccurrence.runSync(db.sql, { id, newId })
}

export function claimOccurrence(
  db: LocalDb,
  task: ScheduledTask,
  at: number,
  next: number | undefined,
  now: number,
): ScheduledOccurrence {
  return db.transactionSync(() => {
    const raw = queries.getScheduledTaskById.runSync(db.sql, { id: task.id })
    const current = raw === null ? undefined : parseScheduledTask(raw)
    if (
      !raw ||
      !current ||
      current.state !== 'active' ||
      current.nextDue === null ||
      current.nextDue !== task.nextDue
    )
      throw new Error('schedule_claim_changed')
    if (queries.getUnfinishedOccurrenceIdByTask.runSync(db.sql, { taskId: task.id }) !== null)
      throw new Error('schedule_already_running')
    const result = parseScheduledOccurrence(
      queries.insertScheduledOccurrence.runSync(db.sql, {
        id: scheduledRequestId(task.id, at),
        taskId: task.id,
        nominalAt: at,
        coalescedFrom: task.nextDue ?? at,
        retryAt: now,
      }),
    )
    queries.updateAdvanceScheduledTaskCursor.runSync(db.sql, {
      id: task.id,
      cursor: at,
      nextDue: raw.executions + 1 >= MAX_SCHEDULE_EXECUTIONS ? null : (next ?? null),
    })
    return result
  })
}

export function pendingOccurrences(
  db: LocalDb,
  now?: number,
): { occurrence: ScheduledOccurrence; task: ScheduledTask }[] {
  return queries.listPendingOccurrences
    .runSync(db.sql, { now: now === undefined ? null : now })
    .map((row) => ({
      occurrence: parseScheduledOccurrence({
        id: row.occId,
        taskId: row.occTaskId,
        nominalAt: row.occNominalAt,
        coalescedFrom: row.occCoalescedFrom,
        state: row.occState,
        submissionId: row.occSubmissionId,
        admissionStarted: row.occAdmissionStarted,
        retryAt: row.occRetryAt,
        attempts: row.occAttempts,
        outcome: row.occOutcome,
        settledAt: row.occSettledAt,
      }),
      task: parseScheduledTask({
        id: row.taskId,
        sourceTask: row.taskSourceTask,
        sourceEntry: row.taskSourceEntry,
        arguments: row.taskArguments,
        instruction: row.taskInstruction,
        ruleJson: row.taskRuleJson,
        category: row.taskCategory,
        followupHop: row.taskFollowupHop,
        sessionMode: row.taskSessionMode,
        state: row.taskState,
        nextDue: row.taskNextDue,
        cursor: row.taskCursor,
        createdAt: row.taskCreatedAt,
      }),
    }))
}

export function markAdmissionStarted(db: LocalDb, id: string): void {
  queries.updateMarkOccurrenceAdmissionStarted.runSync(db.sql, { id })
}

export function recordAccepted(db: LocalDb, id: string, submissionId: number, now: number): void {
  queries.updateAcceptOccurrence.runSync(db.sql, { id, submissionId, retryAt: now + 60_000 })
}

export function settleOccurrence(
  db: LocalDb,
  occurrence: ScheduledOccurrence,
  outcome: string,
  now: number,
  failed = false,
  finishDefinition = failed,
): void {
  if (
    !Number.isSafeInteger(now) ||
    now < 0 ||
    !Number.isSafeInteger(now + EXTENSION_RETENTION_MS)
  ) {
    throw new TypeError('Invalid notification timestamp')
  }
  db.transactionSync(() => {
    const settled = queries.updateSettleOccurrence.runSync(db.sql, {
      id: occurrence.id,
      state: failed ? 'failed' : 'settled',
      outcome,
      settledAt: now,
    })
    if (settled === null) return
    const completion =
      failed || outcome === 'unanswered:model_error' || outcome === 'unanswered:faulted'
        ? 'failed'
        : outcome === 'done'
          ? 'succeeded'
          : outcome === 'unanswered:aborted'
            ? 'cancelled'
            : 'unanswered'
    if (completion !== 'succeeded') {
      insertNotificationRow(
        db,
        {
          source: 'schedule',
          sourceId: occurrence.id,
          outcome: completion,
          summary:
            completion === 'cancelled'
              ? 'Scheduled execution was cancelled.'
              : completion === 'failed'
                ? 'Scheduled execution failed.'
                : 'Scheduled execution ended without an answer.',
          artifactIds: [],
        },
        now,
      )
    }
    queries.updateFinishScheduledTask.runSync(db.sql, {
      id: settled.taskId,
      state: failed ? 'failed' : 'completed',
      failed: finishDefinition ? 1 : 0,
    })
  })
}

export function retryOccurrence(db: LocalDb, occurrence: ScheduledOccurrence, now: number): void {
  queries.updateRetryOccurrence.runSync(db.sql, {
    id: occurrence.id,
    attempts: occurrence.attempts + 1,
    retryAt: now + Math.min(3_600_000, 60_000 * 2 ** Math.min(occurrence.attempts, 6)),
  })
}

export function deferOccurrence(
  db: LocalDb,
  occurrence: ScheduledOccurrence,
  retryAt: number,
): void {
  queries.updateDeferOccurrence.runSync(db.sql, { id: occurrence.id, retryAt })
}

export function nextScheduleWake(db: LocalDb): number | undefined {
  const pending = queries.getNextPendingOccurrenceRetry.runSync(db.sql)?.at
  const next = queries.getNextActiveTaskDue.runSync(db.sql)?.at
  const times = [pending, next].filter((at): at is number => at !== undefined && at !== null)
  return times.length ? Math.min(...times) : undefined
}

export function retainScheduledReceipts(db: LocalDb, now: number): void {
  queries.deleteRetainScheduledOccurrences.runSync(db.sql, { before: now - EXTENSION_RETENTION_MS })
}
