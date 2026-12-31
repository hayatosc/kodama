import * as v from 'valibot'
import { EXTENSION_RETENTION_MS } from '../../contracts.ts'
import { presetScheduleTitle } from '../../control-plane/presets/index.ts'
import { parseEnum, parseJsonValue } from '../../lib/reylo.ts'
import { sliceCodePoints } from '../../lib/slice-code-points.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { DAYS_OFF } from '../scheduling/cron.ts'
import { executionLimit, type ScheduleSpec } from '../scheduling/schedule-spec.ts'
import type { LocalDb } from './local.ts'
import { insertNotificationRow } from './notifications.repository.ts'
import { queries } from './queries/index.ts'

const TASK_CATEGORIES = ['followup', 'schedule'] as const
const SESSION_MODES = ['resume', 'new'] as const
const TASK_STATES = ['active', 'paused', 'completed', 'cancelled', 'failed'] as const
const OCCURRENCE_STATES = ['dispatching', 'submitted', 'settled', 'failed'] as const

const scheduleSpecSchema = v.variant('kind', [
  v.object({ kind: v.literal('once'), start: v.number() }),
  v.object({
    kind: v.literal('interval'),
    start: v.number(),
    every: v.number(),
    end: v.optional(v.number()),
  }),
  v.object({
    kind: v.literal('cron'),
    start: v.number(),
    expression: v.string(),
    timezone: v.string(),
    daysOff: v.optional(v.picklist(DAYS_OFF)),
    end: v.optional(v.number()),
  }),
])

export interface ScheduledTask {
  id: string
  sourceTask: string
  sourceEntry: number
  arguments: string
  instruction: string
  rule: ScheduleSpec
  category: (typeof TASK_CATEGORIES)[number]
  followupHop: number
  sessionMode: (typeof SESSION_MODES)[number]
  state: (typeof TASK_STATES)[number]
  nextDue: number | null
  cursor: number | null
  createdAt: number
}

export interface ScheduledOccurrence {
  id: string
  taskId: string
  nominalAt: number
  coalescedFrom: number
  state: (typeof OCCURRENCE_STATES)[number]
  submissionId: number | null
  admissionStarted: boolean
  retryAt: number
  attempts: number
  outcome: string | null
  settledAt: number | null
}

interface TaskFieldsRow {
  id: string
  instruction: string
  ruleJson: string
  category: string
  followupHop: number
  sessionMode: string
  state: string
  nextDue: number | null
}

function taskFields(row: TaskFieldsRow) {
  return {
    id: row.id,
    instruction: row.instruction,
    rule: v.parse(scheduleSpecSchema, parseJsonValue(row.ruleJson)),
    category: parseEnum(TASK_CATEGORIES, row.category, 'scheduled task category'),
    followupHop: row.followupHop,
    sessionMode: parseEnum(SESSION_MODES, row.sessionMode, 'scheduled task sessionMode'),
    state: parseEnum(TASK_STATES, row.state, 'scheduled task state'),
    nextDue: row.nextDue,
  }
}

function parseScheduledTask(
  row: TaskFieldsRow &
    Pick<ScheduledTask, 'sourceTask' | 'sourceEntry' | 'arguments' | 'cursor' | 'createdAt'>,
): ScheduledTask {
  return {
    ...taskFields(row),
    sourceTask: row.sourceTask,
    sourceEntry: row.sourceEntry,
    arguments: row.arguments,
    cursor: row.cursor,
    createdAt: row.createdAt,
  }
}

function parseScheduledOccurrence(row: {
  id: string
  taskId: string
  nominalAt: number
  coalescedFrom: number
  state: string
  submissionId: number | null
  admissionStarted: boolean
  retryAt: number
  attempts: number
  outcome: string | null
  settledAt: number | null
}): ScheduledOccurrence {
  return {
    ...row,
    state: parseEnum(OCCURRENCE_STATES, row.state, 'scheduled occurrence state'),
  }
}

export const MAX_FOLLOWUP_HOPS = 5
export const MAX_ACTIVE_FOLLOWUPS = 10

export function reservationReplay(
  db: LocalDb,
  sourceTask: string,
  args: string,
): ScheduledTask | undefined {
  const row = queries.getScheduledTaskBySourceTask.runSync(db.sql, { sourceTask })
  if (row === null) return undefined
  const parsed = parseScheduledTask(row)
  if (parsed.arguments !== args) throw new TypeError('schedule_replay_mismatch')
  return parsed
}

export function getReservation(db: LocalDb, id: string): ScheduledTask | undefined {
  const row = queries.getScheduledTaskById.runSync(db.sql, { id })
  return row === null ? undefined : parseScheduledTask(row)
}

const MAX_OPEN_RESERVATIONS = 100

function assertRoomForReservation(db: LocalDb): void {
  if (queries.getOpenScheduledTasksCount.runSync(db.sql).value >= MAX_OPEN_RESERVATIONS)
    throw new Error(
      `schedule_quota: maximum ${MAX_OPEN_RESERVATIONS} active or unsettled reservations`,
    )
}

export function insertReservation(
  db: LocalDb,
  input: {
    sourceTask: string
    sourceEntry: number
    arguments: string
    instruction: string
    rule: ScheduleSpec
    nextDue: number
    category?: 'followup' | 'schedule'
    followupHop?: number
    sessionMode?: 'resume' | 'new'
  },
  now: number,
  consumeApproval?: () => void,
): ScheduledTask {
  return db.transactionSync(() => {
    assertRoomForReservation(db)
    if (input.category === 'followup') {
      const followups = queries.getActiveFollowupTasksCount.runSync(db.sql).value
      if (followups >= MAX_ACTIVE_FOLLOWUPS) {
        throw new Error(
          `schedule_followup_quota: maximum ${MAX_ACTIVE_FOLLOWUPS} active follow-up timers`,
        )
      }
    }
    consumeApproval?.()
    return parseScheduledTask(
      queries.insertScheduledTask.runSync(db.sql, {
        id: uuidv7(),
        sourceTask: input.sourceTask,
        sourceEntry: input.sourceEntry,
        arguments: input.arguments,
        instruction: input.instruction,
        ruleJson: JSON.stringify(input.rule),
        category: input.category ?? 'schedule',
        followupHop: input.followupHop ?? 0,
        sessionMode: input.sessionMode ?? 'new',
        nextDue: input.nextDue,
        createdAt: now,
      }),
    )
  })
}

export function upsertSeededReservation(
  db: LocalDb,
  input: {
    sourceTask: string
    arguments: string
    instruction: string
    resolveSchedule: () => { rule: ScheduleSpec; nextDue: number }
    sessionMode: 'resume' | 'new'
    deferActivation?: boolean
    isDeferred?: (taskId: string) => boolean
  },
  now: number,
): { seeded: boolean; task: ScheduledTask; deferred: boolean } {
  return db.transactionSync(() => {
    const existing = queries.getScheduledTaskBySourceTask.runSync(db.sql, {
      sourceTask: input.sourceTask,
    })
    if (existing === null) {
      assertRoomForReservation(db)
      const { rule, nextDue } = input.resolveSchedule()
      const ruleJson = JSON.stringify(rule)
      const inserted = parseScheduledTask(
        queries.insertScheduledTask.runSync(db.sql, {
          id: uuidv7(),
          sourceTask: input.sourceTask,
          sourceEntry: 0,
          arguments: input.arguments,
          instruction: input.instruction,
          ruleJson,
          category: 'schedule',
          followupHop: 0,
          sessionMode: input.sessionMode,
          nextDue,
          createdAt: now,
        }),
      )
      if (!input.deferActivation) {
        return { seeded: true, task: inserted, deferred: false }
      }
      const paused = queries.updateReseedScheduledTask.runSync(db.sql, {
        id: inserted.id,
        arguments: input.arguments,
        instruction: input.instruction,
        ruleJson,
        sessionMode: input.sessionMode,
        state: 'paused',
        nextDue: null,
        executions: 0,
      })
      if (paused === null) throw new Error(`Scheduled task ${inserted.id} missing during seed`)
      return { seeded: true, task: parseScheduledTask(paused), deferred: true }
    }
    const parsed = parseScheduledTask(existing)
    const isOpen = parsed.state === 'active' || parsed.state === 'paused'
    const exhausted = existing.executions >= executionLimit(parsed.rule)
    const wasDeferred = Boolean(input.isDeferred?.(parsed.id))
    if (isOpen && !exhausted && parsed.arguments === input.arguments) {
      if (wasDeferred && !input.deferActivation && parsed.state === 'paused') {
        const { rule, nextDue } = input.resolveSchedule()
        const activated = queries.updateReseedScheduledTask.runSync(db.sql, {
          id: parsed.id,
          arguments: input.arguments,
          instruction: input.instruction,
          ruleJson: JSON.stringify(rule),
          sessionMode: input.sessionMode,
          state: 'active',
          nextDue,
          executions: existing.executions,
        })
        if (activated === null) {
          throw new Error(`Scheduled task ${parsed.id} missing during activation`)
        }
        return { seeded: true, task: parseScheduledTask(activated), deferred: false }
      }
      return {
        seeded: false,
        task: parsed,
        deferred: wasDeferred && parsed.state === 'paused',
      }
    }
    if (!isOpen) {
      assertRoomForReservation(db)
    }
    const { rule, nextDue } = input.resolveSchedule()
    const targetState: ScheduledTask['state'] =
      isOpen && !exhausted && !wasDeferred ? parsed.state : 'active'
    const deferred = Boolean(input.deferActivation) && targetState === 'active'
    const nextState: ScheduledTask['state'] = deferred ? 'paused' : targetState
    const nextExecutions =
      isOpen && !exhausted && existing.executions < executionLimit(rule) ? existing.executions : 0
    const updated = queries.updateReseedScheduledTask.runSync(db.sql, {
      id: parsed.id,
      arguments: input.arguments,
      instruction: input.instruction,
      ruleJson: JSON.stringify(rule),
      sessionMode: input.sessionMode,
      state: nextState,
      nextDue: nextState === 'active' ? nextDue : null,
      executions: nextExecutions,
    })
    if (updated === null) throw new Error(`Scheduled task ${parsed.id} missing during reseed`)
    return { seeded: true, task: parseScheduledTask(updated), deferred }
  })
}

/** What a cancelled reservation was, so that it can be shown and brought back as it was. */
interface CancelledReservation {
  title: string
  rule: ScheduleSpec
  state: 'active' | 'paused'
}

export function cancellationReplay(db: LocalDb, sourceTask: string, id: string) {
  const row = db.kv.get<{ id: string; inFlight?: string; cancelled?: CancelledReservation }>(
    `kodama:cancelled-by:${sourceTask}`,
  )
  if (!row) return undefined
  if (row.id !== id) throw new TypeError('schedule_replay_mismatch')
  return {
    status: 'cancelled',
    inFlight: row.inFlight ?? undefined,
    tooLateForCurrent: row.inFlight !== undefined,
    ...(row.cancelled && { cancelled: row.cancelled }),
  }
}

export function cancelReservation(
  db: LocalDb,
  id: string,
  consumeApproval?: () => void,
  sourceTask?: string,
) {
  return db.transactionSync(() => {
    const raw = queries.getScheduledTaskById.runSync(db.sql, { id })
    if (raw === null) return { status: 'not_found' }
    const row = parseScheduledTask(raw)
    const pending = queries.getUnfinishedOccurrenceIdByTask.runSync(db.sql, { taskId: id })
    const running = { inFlight: pending?.id, tooLateForCurrent: pending !== null }
    if (row.state !== 'active' && row.state !== 'paused') return { status: row.state, ...running }
    const cancelled = { title: noticeSubject(row), rule: row.rule, state: row.state }
    consumeApproval?.()
    queries.updateCancelScheduledTask.runSync(db.sql, { id })
    if (sourceTask)
      db.kv.put(`kodama:cancelled-by:${sourceTask}`, { id, inFlight: pending?.id, cancelled })
    return { status: 'cancelled', ...running, cancelled }
  })
}

export function updateReservation(
  db: LocalDb,
  id: string,
  patch: {
    action?: 'pause' | 'resume' | 'edit'
    instruction?: string
    rule?: ScheduleSpec
    nextDue?: number | null
    sessionMode?: 'resume' | 'new'
    followupHop?: number
  },
  consumeApproval?: () => void,
) {
  return db.transactionSync(() => {
    const raw = queries.getScheduledTaskById.runSync(db.sql, { id })
    if (raw === null) return { status: 'not_found' as const }
    const row = parseScheduledTask(raw)
    const restores =
      row.state === 'cancelled' && (patch.action === 'resume' || patch.action === 'pause')
    if (row.state !== 'active' && row.state !== 'paused' && !restores) {
      return { status: row.state, updated: false }
    }
    const rule = patch.rule ?? row.rule
    if (raw.executions >= executionLimit(rule)) throw new Error('schedule_execution_limit')
    if (restores) assertRoomForReservation(db)
    let nextState: ScheduledTask['state'] = row.state
    if (patch.action === 'pause') nextState = 'paused'
    if (patch.action === 'resume') nextState = 'active'
    const category = rule.kind === 'once' ? row.category : 'schedule'
    if (category === 'followup' && row.state !== 'active' && nextState === 'active') {
      const followups = queries.getActiveFollowupTasksCount.runSync(db.sql).value
      if (followups >= MAX_ACTIVE_FOLLOWUPS) {
        throw new Error(
          `schedule_followup_quota: maximum ${MAX_ACTIVE_FOLLOWUPS} active follow-up timers`,
        )
      }
    }
    consumeApproval?.()
    const updated = queries.updateScheduledTask.runSync(db.sql, {
      id,
      state: nextState,
      instruction: patch.instruction ?? row.instruction,
      ruleJson: JSON.stringify(rule),
      category,
      nextDue: patch.nextDue === undefined ? row.nextDue : patch.nextDue,
      cursor: patch.rule === undefined ? row.cursor : null,
      sessionMode: patch.sessionMode ?? row.sessionMode,
      followupHop: patch.followupHop ?? row.followupHop,
    })
    if (updated === null) throw new Error(`Scheduled task ${id} missing during update`)
    return { status: 'updated' as const, task: parseScheduledTask(updated) }
  })
}

export function listReservations(
  db: LocalDb,
  filter?: ScheduledTask['state'] | 'open',
  cursor?: string,
) {
  const limit = filter === 'open' ? MAX_OPEN_RESERVATIONS : 50
  const rows = queries.listScheduledTasks.runSync(db.sql, {
    state: filter ?? null,
    cursor: cursor ?? null,
    limit: limit + 1,
  })
  const page = rows.slice(0, limit)
  const latest = new Map<string, ScheduledOccurrence>()
  if (page.length) {
    const idsJson = JSON.stringify(page.map((row) => row.id))
    for (const row of queries.listLatestOccurrencesByTask.runSync(db.sql, { idsJson }))
      latest.set(row.taskId, parseScheduledOccurrence(row))
  }
  return {
    tasks: page.map((row) => {
      const { id: taskId, rule: schedule, ...task } = taskFields(row)
      return {
        taskId,
        schedule,
        ...task,
        executions: row.executions,
        maxExecutions: executionLimit(schedule),
        latest: latest.get(taskId),
      }
    }),
    nextCursor: rows.length > limit ? page.at(-1)?.id : undefined,
  }
}

export function dueReservations(db: LocalDb, now: number): ScheduledTask[] {
  return queries.listDueScheduledTasks.runSync(db.sql, { now }).map(parseScheduledTask)
}

export function scheduledRequestId(taskId: string, nominalAt: number): string {
  return `scheduled:${taskId}:${nominalAt}`
}

export function rekeyOccurrence(db: LocalDb, id: string, newId: string): void {
  queries.updateRekeyScheduledOccurrence.runSync(db.sql, { id, newId })
}

function noticeSubject(task: ScheduledTask): string {
  const title = presetScheduleTitle(task.instruction) ?? task.instruction.trim().split('\n', 1)[0]
  return sliceCodePoints(title ?? '', 0, 240)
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
    const limit = executionLimit(current.rule)
    if (raw.executions >= limit) throw new Error('schedule_execution_limit')
    const result = parseScheduledOccurrence(
      queries.insertScheduledOccurrence.runSync(db.sql, {
        id: scheduledRequestId(task.id, at),
        taskId: task.id,
        nominalAt: at,
        coalescedFrom: task.nextDue ?? at,
        retryAt: now,
      }),
    )
    const exhausted = raw.executions + 1 >= limit
    queries.updateAdvanceScheduledTaskCursor.runSync(db.sql, {
      id: task.id,
      cursor: at,
      nextDue: exhausted ? null : (next ?? null),
    })
    if (exhausted && next !== undefined) {
      const subject = noticeSubject(current)
      insertNotificationRow(
        db,
        {
          source: 'schedule',
          sourceId: `${result.id}:limit`,
          outcome: 'succeeded',
          ...(subject && { details: subject }),
          summary: 'Schedule reached its execution limit.',
          artifactIds: [],
        },
        now,
      )
    }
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
      const task = getReservation(db, settled.taskId)
      const subject = task && noticeSubject(task)
      insertNotificationRow(
        db,
        {
          source: 'schedule',
          sourceId: occurrence.id,
          outcome: completion,
          ...(subject && { details: subject }),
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
