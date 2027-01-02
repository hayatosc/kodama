import { uuidv7 } from '../../shared/uuid.ts'
import { MAX_ACTIVE_FOLLOWUPS } from '../../protocol/schedules.ts'
import type { ScheduleRule } from '../../protocol/schedules.ts'
import type { LocalDb } from './db.ts'
import { queries } from './queries/index.ts'
import {
  MAX_SCHEDULE_EXECUTIONS,
  parseScheduledOccurrence,
  parseScheduledTask,
  taskFields,
  type ScheduledOccurrence,
  type ScheduledTask,
} from './scheduled-tasks-types.ts'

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

export function insertReservation(
  db: LocalDb,
  input: {
    sourceTask: string
    sourceEntry: number
    arguments: string
    instruction: string
    rule: ScheduleRule
    nextDue: number
    category?: 'followup' | 'schedule'
    followupHop?: number
    sessionMode?: 'resume' | 'new'
  },
  now: number,
  consumeApproval?: () => void,
): ScheduledTask {
  return db.transactionSync(() => {
    const open = queries.getOpenScheduledTasksCount.runSync(db.sql).value
    if (open >= MAX_OPEN_RESERVATIONS)
      throw new Error(
        `schedule_quota: maximum ${MAX_OPEN_RESERVATIONS} active or unsettled reservations`,
      )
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
    resolveSchedule: () => { rule: ScheduleRule; nextDue: number }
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
      const open = queries.getOpenScheduledTasksCount.runSync(db.sql).value
      if (open >= MAX_OPEN_RESERVATIONS) {
        throw new Error(
          `schedule_quota: maximum ${MAX_OPEN_RESERVATIONS} active or unsettled reservations`,
        )
      }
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
    const exhausted = existing.executions >= MAX_SCHEDULE_EXECUTIONS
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
      const open = queries.getOpenScheduledTasksCount.runSync(db.sql).value
      if (open >= MAX_OPEN_RESERVATIONS) {
        throw new Error(
          `schedule_quota: maximum ${MAX_OPEN_RESERVATIONS} active or unsettled reservations`,
        )
      }
    }
    const { rule, nextDue } = input.resolveSchedule()
    const targetState: ScheduledTask['state'] =
      isOpen && !exhausted && !wasDeferred ? parsed.state : 'active'
    const deferred = Boolean(input.deferActivation) && targetState === 'active'
    const nextState: ScheduledTask['state'] = deferred ? 'paused' : targetState
    const nextExecutions = isOpen && !exhausted ? existing.executions : 0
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

export function cancellationReplay(db: LocalDb, sourceTask: string, id: string) {
  const row = db.kv.get<{ id: string; inFlight?: string }>(`kodama:cancelled-by:${sourceTask}`)
  if (!row) return undefined
  if (row.id !== id) throw new TypeError('schedule_replay_mismatch')
  return {
    status: 'cancelled',
    inFlight: row.inFlight ?? undefined,
    tooLateForCurrent: row.inFlight !== undefined,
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
    const stoppable = row.state === 'active' || row.state === 'paused'
    const pending = queries.getUnfinishedOccurrenceIdByTask.runSync(db.sql, { taskId: id })
    if (stoppable) {
      consumeApproval?.()
      queries.updateCancelScheduledTask.runSync(db.sql, { id })
      if (sourceTask) db.kv.put(`kodama:cancelled-by:${sourceTask}`, { id, inFlight: pending?.id })
    }
    return {
      status: stoppable ? 'cancelled' : row.state,
      inFlight: pending?.id,
      tooLateForCurrent: pending !== null,
    }
  })
}

export function updateReservation(
  db: LocalDb,
  id: string,
  patch: {
    action?: 'pause' | 'resume' | 'edit'
    instruction?: string
    rule?: ScheduleRule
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
    if (row.state !== 'active' && row.state !== 'paused') {
      return { status: row.state, updated: false }
    }
    if (raw.executions >= MAX_SCHEDULE_EXECUTIONS) throw new Error('schedule_execution_limit')
    let nextState: ScheduledTask['state'] = row.state
    if (patch.action === 'pause') nextState = 'paused'
    if (patch.action === 'resume') nextState = 'active'
    const rule = patch.rule ?? row.rule
    const category = rule.kind === 'once' ? row.category : 'schedule'
    if (category === 'followup' && row.state === 'paused' && nextState === 'active') {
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
        maxExecutions: MAX_SCHEDULE_EXECUTIONS,
        latest: latest.get(taskId),
      }
    }),
    nextCursor: rows.length > limit ? page.at(-1)?.id : undefined,
  }
}

export function dueReservations(db: LocalDb, now: number): ScheduledTask[] {
  return queries.listDueScheduledTasks.runSync(db.sql, { now }).map(parseScheduledTask)
}
