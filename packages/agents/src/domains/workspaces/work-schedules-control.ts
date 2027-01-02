import type { WorkScheduleControlRequest, WorkScheduleView } from '../../protocol.ts'
import type { LocalDb } from '../object-storage/db.ts'
import { normalizeSchedule, nextAfter } from '../agent/scheduling/schedule-spec.ts'
import {
  getWorkSchedule,
  getWorkScheduleCommand,
  insertWorkScheduleCommand,
  listWorkSchedules,
  updateWorkSchedule,
} from './storage/schedules.ts'
import { workspaceState } from './storage/workspace.ts'
import type { WorkspaceState } from './types.ts'
import {
  pendingOccurrence,
  scheduleEligible,
  scheduleView,
  stopSchedule,
  type WorkspaceWorkSchedulesDeps,
} from './work-schedules-shared.ts'

export async function controlWorkSchedule(
  deps: WorkspaceWorkSchedulesDeps,
  scheduleId: string,
  request: WorkScheduleControlRequest,
): Promise<WorkScheduleView> {
  const db = await deps.local
  const state = workspaceState(db)
  if (state === undefined) throw new TypeError('workspace_unavailable')
  const row = getWorkSchedule(db, state.workspaceId, scheduleId)
  if (row === undefined) throw new TypeError('work_schedule_unavailable')
  const existingCommand = getWorkScheduleCommand(db, state.workspaceId, request.requestId)
  if (existingCommand !== undefined) {
    if (existingCommand.scheduleId !== scheduleId || existingCommand.action !== request.action) {
      throw new Error('work_schedule_conflict')
    }
    return scheduleView(deps, row)
  }
  const now = Date.now()
  if (request.action === 'cancel') {
    insertWorkScheduleCommand(
      db,
      {
        requestId: request.requestId,
        workspaceId: state.workspaceId,
        scheduleId,
        action: request.action,
      },
      now,
    )
    stopSchedule(db, row, 'cancelled', now)
  } else if (request.action === 'pause') {
    if (row.state !== 'active' && row.state !== 'paused') {
      throw new TypeError('work_schedule_unavailable')
    }
    insertWorkScheduleCommand(
      db,
      {
        requestId: request.requestId,
        workspaceId: state.workspaceId,
        scheduleId,
        action: request.action,
      },
      now,
    )
    updateWorkSchedule(db, state.workspaceId, scheduleId, {
      state: 'paused',
      nextDue: pendingOccurrence(db, row)?.dueAt ?? null,
      updatedAt: now,
    })
  } else {
    if (row.state !== 'paused' && row.state !== 'suspended') {
      throw new TypeError('work_schedule_unavailable')
    }
    if (row.executions >= row.maxExecutions) throw new TypeError('work_schedule_exhausted')
    if (!(await scheduleEligible(deps, db, row))) throw new TypeError('work_assignee_unavailable')
    const racedCommand = getWorkScheduleCommand(db, state.workspaceId, request.requestId)
    if (racedCommand !== undefined) {
      if (racedCommand.scheduleId !== scheduleId || racedCommand.action !== request.action) {
        throw new Error('work_schedule_conflict')
      }
      const current = getWorkSchedule(db, state.workspaceId, scheduleId)
      if (current !== undefined) return scheduleView(deps, current)
    }
    const spec = normalizeSchedule(
      {
        kind: 'interval',
        every_seconds: row.everySeconds,
        start_at: new Date(row.startAt).toISOString(),
      },
      row.startAt - 1,
    )
    const next = pendingOccurrence(db, row)?.dueAt ?? nextAfter(spec, Date.now())
    if (next === undefined) throw new TypeError('work_schedule_exhausted')
    const fresh = getWorkSchedule(db, state.workspaceId, scheduleId)
    if (fresh === undefined) throw new TypeError('work_schedule_unavailable')
    insertWorkScheduleCommand(
      db,
      {
        requestId: request.requestId,
        workspaceId: state.workspaceId,
        scheduleId,
        action: request.action,
      },
      now,
    )
    if (fresh.state !== row.state || fresh.executions !== row.executions) {
      return scheduleView(deps, fresh)
    }
    updateWorkSchedule(db, state.workspaceId, scheduleId, {
      state: 'active',
      nextDue: next,
      updatedAt: now,
    })
    await deps.scheduleRetry(next)
  }
  deps.publishSchedule(state.workspaceId, scheduleId)
  const updated = getWorkSchedule(db, state.workspaceId, scheduleId)
  if (updated === undefined) throw new TypeError('work_schedule_unavailable')
  return scheduleView(deps, updated)
}
export function suspendIneligibleWorkSchedules(
  deps: WorkspaceWorkSchedulesDeps,
  db: LocalDb,
  state: WorkspaceState,
) {
  const now = Date.now()
  for (const row of listWorkSchedules(db, state.workspaceId)) {
    if (row.state !== 'active') continue
    const eligible =
      state.status === 'active' &&
      state.memberIds.includes(row.assigneeAgentId) &&
      (state.memberGenerations[row.assigneeAgentId] ?? 1) === row.memberGeneration
    if (eligible) continue
    stopSchedule(db, row, 'suspended', now)
    deps.publishSchedule(state.workspaceId, row.scheduleId)
  }
}
