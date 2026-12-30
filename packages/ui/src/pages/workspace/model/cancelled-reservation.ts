import { isRecord } from '#shared/lib/record.js'
import { undoOfCancel, type ReservationMove } from '#widgets/profile-panel/model/profile.js'
import { scheduleRule } from './schedule-view.js'
import { resultObject, type AgentLive } from './transcript.js'
import type { ScheduledTaskView } from '@kodama/agents/protocol'

export interface CancelledReservation {
  taskId: string
  title: string
  undo: ReservationMove
}

/**
 * The reservations that are still cancelled and have runs ahead, by the key of the step that
 * cancelled each of them last.
 */
export function cancelledReservations(
  live: Pick<AgentLive, 'items' | 'tools'>,
  open: readonly ScheduledTaskView[],
  now: number,
): Map<string, CancelledReservation> {
  const steps = new Map<string, CancelledReservation>()
  const seen = new Set(open.map((task) => task.taskId))
  for (const item of live.items.toReversed()) {
    if (item.kind !== 'tool' || item.name !== 'cancel_scheduled_task') continue
    const taskId = item.args.task_id
    const progress = live.tools[item.key]
    if (progress?.state !== 'done' || typeof taskId !== 'string' || seen.has(taskId)) continue
    const cancelled = resultObject(progress.result)?.cancelled
    if (!isRecord(cancelled) || typeof cancelled.title !== 'string') continue
    seen.add(taskId)
    const rule = scheduleRule(cancelled.rule)
    if (!rule || (cancelled.state !== 'active' && cancelled.state !== 'paused')) continue
    const undo = undoOfCancel({ rule, state: cancelled.state }, now)
    if (undo) steps.set(item.key, { taskId, title: cancelled.title, undo })
  }
  return steps
}
