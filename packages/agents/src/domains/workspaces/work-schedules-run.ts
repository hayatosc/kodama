import type { LocalDb } from '../object-storage/db.ts'
import { errorText } from '../../shared/errors.ts'
import { uuidv7 } from '../../shared/uuid.ts'
import { normalizeSchedule, nextAfter } from '../agent/scheduling/schedule-spec.ts'
import { managementDb } from '../registry/db.ts'
import { getWork, getWorkByRequest } from '../registry/work-db.ts'
import { startWork as startWorkFlow } from './work/flow.ts'
import {
  getScheduleOccurrenceByDue,
  getWorkSchedule,
  insertScheduleOccurrence,
  listDueWorkSchedules,
  listWorkSchedules,
  updateScheduleOccurrence,
  updateWorkSchedule,
  type ScheduleRow,
} from './storage/schedules.ts'
import { workspaceState } from './storage/workspace.ts'
import {
  scheduleAssignee,
  scheduleCall,
  scheduleEligible,
  stopSchedule,
  type WorkspaceWorkSchedulesDeps,
} from './work-schedules-shared.ts'

export async function runDueWorkSchedules(
  deps: WorkspaceWorkSchedulesDeps,
  db: LocalDb,
): Promise<void> {
  const state = workspaceState(db)
  if (state === undefined) return
  const now = Date.now()
  const suspend = (row: ScheduleRow) => {
    const current = getWorkSchedule(db, state.workspaceId, row.scheduleId)
    if (
      current === undefined ||
      current.state !== 'active' ||
      current.nextDue !== row.nextDue ||
      current.executions !== row.executions
    ) {
      return
    }
    stopSchedule(db, current, 'suspended', Date.now())
    deps.publishSchedule(state.workspaceId, row.scheduleId)
  }
  if (state.status !== 'active') {
    for (const row of listWorkSchedules(db, state.workspaceId)) {
      if (row.state === 'active') suspend(row)
    }
    return
  }
  let wakeAt: number | undefined
  let admitted = 0
  const deferred = new Set<string>()
  const defer = (row: ScheduleRow) => {
    deferred.add(row.scheduleId)
    wakeAt = Math.min(wakeAt ?? Number.MAX_SAFE_INTEGER, now + 60_000)
  }
  const dueRows = listDueWorkSchedules(db, state.workspaceId, now)
  for (const row of dueRows) {
    try {
      if (admitted >= 20) {
        wakeAt = Math.min(wakeAt ?? Number.MAX_SAFE_INTEGER, now + 1000)
        break
      }
      const dueAt = row.nextDue
      if (dueAt === undefined) continue
      if (row.executions >= row.maxExecutions) {
        updateWorkSchedule(db, state.workspaceId, row.scheduleId, {
          state: 'exhausted',
          nextDue: null,
          updatedAt: now,
        })
        deps.publishSchedule(state.workspaceId, row.scheduleId)
        continue
      }
      if (row.latestWorkId !== undefined) {
        const latest = await getWork(managementDb(deps.env.MANAGEMENT_DB), row.latestWorkId)
        if (
          latest !== undefined &&
          ['queued', 'running', 'waiting_input', 'waiting_approval', 'paused'].includes(
            latest.status,
          )
        ) {
          defer(row)
          continue
        }
      }
      const assignee = await scheduleAssignee(deps, db, row)
      if (assignee === undefined) {
        suspend(row)
        continue
      }
      const requestId = `work-schedule-${row.scheduleId}-${dueAt}`
      const existing = getScheduleOccurrenceByDue(db, row.scheduleId, dueAt)
      // A pending agent update would fail the start, so wait instead of spending an execution.
      if (existing?.workId === undefined && assignee.currentVersion !== assignee.appliedVersion) {
        defer(row)
        continue
      }
      const occurrence = existing ?? {
        occurrenceId: uuidv7(now),
        scheduleId: row.scheduleId,
        workspaceId: state.workspaceId,
        dueAt,
        requestId,
        state: 'queued' as const,
      }
      if (existing === undefined) insertScheduleOccurrence(db, occurrence, now)
      const stillDue = (schedule: ScheduleRow | undefined) =>
        schedule?.state === 'active' &&
        schedule.nextDue === dueAt &&
        schedule.executions === row.executions
      const isDue = () => stillDue(getWorkSchedule(db, state.workspaceId, row.scheduleId))
      if (!isDue()) continue
      const start = async () =>
        startWorkFlow(
          scheduleCall(deps),
          {
            requestId,
            workspaceId: state.workspaceId,
            sourceMessageId: row.sourceMessageId,
            assigneeAgentId: row.assigneeAgentId,
            title: row.title,
            context: row.context,
            inputIds: row.inputIds,
            ...(row.allowedTools === undefined ? {} : { allowedTools: row.allowedTools }),
          },
          {
            memberGeneration: row.memberGeneration,
            assertDue() {
              if (!isDue()) throw new Error('work_schedule_unavailable')
            },
          },
        )
      let work: Awaited<ReturnType<typeof startWorkFlow>> | undefined
      if (existing?.state === 'started' && existing.workId !== undefined) {
        const existingWork = await getWork(managementDb(deps.env.MANAGEMENT_DB), existing.workId)
        if (
          existingWork !== undefined &&
          !(existingWork.status === 'running' && existingWork.submissionId === undefined)
        ) {
          work = existingWork
        }
      }
      if (work === undefined)
        try {
          work = await start()
        } catch (error) {
          if (error instanceof Error && error.message === 'work_schedule_unavailable') continue
          if (error instanceof Error && error.message.includes('work_conflict')) {
            suspend(row)
            continue
          }
          const recovered = await getWorkByRequest(
            managementDb(deps.env.MANAGEMENT_DB),
            state.workspaceId,
            requestId,
          )
          if (recovered === undefined) {
            if (error instanceof TypeError) {
              updateScheduleOccurrence(db, occurrence.occurrenceId, {
                state: 'failed',
                updatedAt: now,
              })
              suspend(row)
            } else {
              defer(row)
            }
            continue
          }
          if (
            recovered.status === 'queued' ||
            (recovered.status === 'running' && recovered.submissionId === undefined)
          ) {
            try {
              work = await start()
            } catch {
              defer(row)
              continue
            }
          } else {
            work = recovered
          }
        }
      // An agent update that began after the check above leaves the start for the next wake: queued,
      // or running without a submission when an earlier attempt stopped partway.
      if (
        work.status === 'queued' ||
        (work.status === 'running' && work.submissionId === undefined)
      ) {
        defer(row)
        continue
      }
      admitted += 1
      const after = getWorkSchedule(db, state.workspaceId, row.scheduleId)
      if (after === undefined) continue
      updateScheduleOccurrence(db, occurrence.occurrenceId, {
        state: 'started',
        workId: work.workId,
        updatedAt: now,
      })
      const eligible = stillDue(after) && (await scheduleEligible(deps, db, row))
      const latest = getWorkSchedule(db, state.workspaceId, row.scheduleId)
      if (latest === undefined || latest.latestRequestId === requestId) continue
      const executions = latest.executions + 1
      const updatedAt = Date.now()
      let status = latest.state
      let next = latest.nextDue
      if (status !== 'cancelled' && executions >= latest.maxExecutions) {
        status = 'exhausted'
        next = undefined
      } else if (stillDue(latest)) {
        if (eligible) {
          const spec = normalizeSchedule(
            {
              kind: 'interval',
              every_seconds: row.everySeconds,
              start_at: new Date(row.startAt).toISOString(),
            },
            row.startAt - 1,
          )
          next = nextAfter(spec, Math.max(updatedAt, dueAt))
          if (next === undefined) status = 'exhausted'
        } else {
          status = 'suspended'
          next = undefined
        }
      } else if (next === dueAt) {
        next = undefined
      }
      updateWorkSchedule(db, state.workspaceId, row.scheduleId, {
        state: status,
        executions,
        latestWorkId: work.workId,
        latestRequestId: requestId,
        updatedAt,
        nextDue: next ?? null,
      })
      deps.publishSchedule(state.workspaceId, row.scheduleId)
    } catch (error) {
      // The alarm must keep a wake even while D1 is unavailable; retries inside it run out.
      console.warn('Work schedule deferred', row.scheduleId, errorText(error))
      defer(row)
    }
  }
  const rows = listWorkSchedules(db, state.workspaceId).filter(
    (row) => row.state === 'active' && row.nextDue !== undefined,
  )
  const remainingDue = rows.some(
    (row) => (row.nextDue ?? Infinity) <= Date.now() && !deferred.has(row.scheduleId),
  )
  if (remainingDue) wakeAt = Math.min(wakeAt ?? Number.MAX_SAFE_INTEGER, Date.now() + 1000)
  const earliest = Math.min(
    wakeAt ?? Number.MAX_SAFE_INTEGER,
    ...rows
      .filter((row) => (row.nextDue ?? Infinity) > Date.now())
      .map((row) => row.nextDue ?? Number.MAX_SAFE_INTEGER),
  )
  if (earliest !== Number.MAX_SAFE_INTEGER) await deps.scheduleRetry(earliest)
}
