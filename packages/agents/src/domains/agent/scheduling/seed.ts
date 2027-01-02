import * as v from 'valibot'
import type { LocalDb } from '../../object-storage/db.ts'
import {
  getReservation,
  updateReservation,
  upsertSeededReservation,
} from '../../object-storage/scheduled-tasks.ts'
import { nextAfter, normalizeSchedule, ScheduleSchema } from './schedule-spec.ts'
import { armScheduling } from './alarms.ts'
import { rearmScheduling } from './reconcile.ts'
import { readDeferredPresetSchedules, writeDeferredPresetSchedules } from './deferred.ts'

export interface SeedScheduledTaskInput {
  key: string
  schedule: v.InferOutput<typeof ScheduleSchema>
  instruction: string
  sessionMode?: 'new' | 'resume'
}

export interface SeedScheduledTasksOptions {
  deferActivation?: boolean
}

export async function activateDeferredSeededTasks(
  local: LocalDb,
  storage: DurableObjectStorage,
  now = Date.now(),
): Promise<number> {
  const deferred = readDeferredPresetSchedules(local)
  if (deferred.size === 0) return 0
  let activated = 0
  for (const taskId of deferred) {
    const target = getReservation(local, taskId)
    if (!target || target.state !== 'paused') {
      deferred.delete(taskId)
      continue
    }
    const anchor = Math.max(now, target.cursor ?? target.rule.start - 1)
    const nextDue = nextAfter(target.rule, anchor)
    if (nextDue === undefined) {
      deferred.delete(taskId)
      continue
    }
    updateReservation(local, taskId, { action: 'resume', nextDue })
    deferred.delete(taskId)
    activated += 1
  }
  writeDeferredPresetSchedules(local, deferred)
  if (activated > 0) {
    await armScheduling(storage)
    await rearmScheduling(local, storage)
  }
  return activated
}

export async function seedScheduledTasks(
  local: LocalDb,
  storage: DurableObjectStorage,
  tasks: readonly SeedScheduledTaskInput[],
  now = Date.now(),
  options?: SeedScheduledTasksOptions,
): Promise<{ seeded: number; skipped: number }> {
  let seeded = 0
  let skipped = 0
  const deferActivation = options?.deferActivation ?? false
  const deferred = readDeferredPresetSchedules(local)
  try {
    for (const item of tasks) {
      const schedule = v.parse(ScheduleSchema, item.schedule)
      const sessionMode = item.sessionMode ?? 'new'
      const args = JSON.stringify({
        schedule,
        instruction: item.instruction,
        session_mode: sessionMode,
      })
      const result = upsertSeededReservation(
        local,
        {
          sourceTask: item.key,
          arguments: args,
          instruction: item.instruction,
          resolveSchedule: () => {
            const rule = normalizeSchedule(schedule, now)
            const first = nextAfter(rule, rule.start - 1)
            if (first === undefined) throw new TypeError('schedule_empty')
            return { rule, nextDue: first }
          },
          sessionMode,
          deferActivation,
          isDeferred: (taskId) => deferred.has(taskId),
        },
        now,
      )
      local.kv.put(`kodama:preset-schedule:${item.key}`, result.task.id)
      if (result.deferred) deferred.add(result.task.id)
      else deferred.delete(result.task.id)
      writeDeferredPresetSchedules(local, deferred)
      if (result.seeded) seeded += 1
      else skipped += 1
    }
  } finally {
    if (!deferActivation && (seeded > 0 || skipped > 0)) {
      await armScheduling(storage)
      await rearmScheduling(local, storage)
    }
  }
  return { seeded, skipped }
}
