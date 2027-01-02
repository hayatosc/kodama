import * as v from 'valibot'
import type { LocalDb } from '../../object-storage/db.ts'
import {
  cancelReservation,
  getReservation,
  insertReservation,
  reservationReplay,
  updateReservation,
} from '../../object-storage/scheduled-tasks.ts'
import { nextAfter, normalizeSchedule, ScheduleSchema } from './schedule-spec.ts'
import { armScheduling } from './alarms.ts'
import { rearmScheduling } from './reconcile.ts'
import { clearDeferredPresetSchedule } from './deferred.ts'

export interface DirectScheduleManageInput {
  sourceKey: string
  operation: 'create' | 'pause' | 'resume' | 'edit' | 'cancel'
  taskId?: string
  schedule?: v.InferOutput<typeof ScheduleSchema>
  instruction?: string
  sessionMode?: 'new' | 'resume'
}

export async function manageScheduledTaskDirect(
  local: LocalDb,
  storage: DurableObjectStorage,
  input: DirectScheduleManageInput,
  now = Date.now(),
): Promise<{ status: string; taskId?: string }> {
  if (input.operation === 'cancel') {
    if (!input.taskId) throw new TypeError('manage_agent_schedule cancel requires taskId')
    const result = cancelReservation(local, input.taskId, undefined, input.sourceKey)
    clearDeferredPresetSchedule(local, input.taskId)
    await rearmScheduling(local, storage)
    return { status: result.status, taskId: input.taskId }
  }
  if (input.operation === 'create') {
    if (!input.schedule || !input.instruction) {
      throw new TypeError('manage_agent_schedule create requires schedule and instruction')
    }
    const schedule = v.parse(ScheduleSchema, input.schedule)
    const args = JSON.stringify({
      schedule,
      instruction: input.instruction,
      session_mode: input.sessionMode ?? 'new',
    })
    const replay = reservationReplay(local, input.sourceKey, args)
    if (replay) {
      await armScheduling(storage)
      await rearmScheduling(local, storage)
      return { status: replay.state, taskId: replay.id }
    }
    const rule = normalizeSchedule(schedule, now)
    const first = nextAfter(rule, rule.start - 1)
    if (first === undefined) throw new TypeError('schedule_empty')
    const inserted = insertReservation(
      local,
      {
        sourceTask: input.sourceKey,
        sourceEntry: 0,
        arguments: args,
        instruction: input.instruction,
        rule,
        nextDue: first,
        category: 'schedule',
        followupHop: 0,
        sessionMode: input.sessionMode ?? 'new',
      },
      now,
    )
    await armScheduling(storage)
    await rearmScheduling(local, storage)
    return { status: inserted.state, taskId: inserted.id }
  }
  if (!input.taskId) throw new TypeError(`manage_agent_schedule ${input.operation} requires taskId`)
  const target = getReservation(local, input.taskId)
  if (!target) return { status: 'not_found' }
  const rule = input.schedule
    ? normalizeSchedule(v.parse(ScheduleSchema, input.schedule), now)
    : undefined
  let nextDue: number | null | undefined = undefined
  if (rule) {
    const first = nextAfter(rule, rule.start - 1)
    if (first === undefined) throw new TypeError('schedule_empty')
    nextDue = first
  } else if (input.operation === 'resume') {
    const anchor = Math.max(now, target.cursor ?? target.rule.start - 1)
    const resumed = nextAfter(target.rule, anchor)
    if (resumed === undefined) throw new TypeError('schedule_empty')
    nextDue = resumed
  }
  const updated = updateReservation(local, input.taskId, {
    action: input.operation,
    ...(input.instruction === undefined ? {} : { instruction: input.instruction }),
    ...(rule === undefined ? {} : { rule }),
    ...(nextDue === undefined ? {} : { nextDue }),
    ...(input.sessionMode === undefined ? {} : { sessionMode: input.sessionMode }),
  })
  if (input.operation === 'pause' || input.operation === 'resume') {
    clearDeferredPresetSchedule(local, input.taskId)
  }
  await armScheduling(storage)
  await rearmScheduling(local, storage)
  return { status: updated.status, taskId: input.taskId }
}
