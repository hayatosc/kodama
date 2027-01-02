import type { WorkScheduleView, WorkspaceFileView } from '../../protocol.ts'
import type { AgentEnv } from '../../env.ts'
import type { LocalDb } from '../object-storage/db.ts'
import { managementDb } from '../registry/db.ts'
import { createAgentModels } from '../model-catalog/models.ts'
import { findAgentById } from '../registry/registry-db.ts'
import { getWork } from '../registry/work-db.ts'
import {
  getScheduleOccurrenceByDue,
  updateWorkSchedule,
  type ScheduleRow,
} from './storage/schedules.ts'
import { workspaceState } from './storage/workspace.ts'

export interface WorkspaceWorkSchedulesDeps {
  env: AgentEnv
  local: Promise<LocalDb>
  scheduleRetry: (at: number) => Promise<void>
  publishSchedule: (workspaceId: string, scheduleId: string) => void
  resolveWorkInputs: (fileIds: readonly string[]) => Promise<WorkspaceFileView[]>
}

export function pendingOccurrence(db: LocalDb, row: ScheduleRow) {
  if (row.nextDue === undefined) return undefined
  const occurrence = getScheduleOccurrenceByDue(db, row.scheduleId, row.nextDue)
  if (
    occurrence?.state === 'queued' ||
    (occurrence?.state === 'started' && occurrence.requestId !== row.latestRequestId)
  ) {
    return occurrence
  }
  return undefined
}

export function stopSchedule(
  db: LocalDb,
  row: ScheduleRow,
  state: 'suspended' | 'cancelled',
  updatedAt: number,
): void {
  const pending = pendingOccurrence(db, row)
  const started = pending?.state === 'started' ? pending : undefined
  const executions = row.executions + (started === undefined ? 0 : 1)
  updateWorkSchedule(db, row.workspaceId, row.scheduleId, {
    state: state === 'suspended' && executions >= row.maxExecutions ? 'exhausted' : state,
    executions,
    ...(started === undefined
      ? {}
      : { latestRequestId: started.requestId, latestWorkId: started.workId }),
    nextDue: null,
    updatedAt,
  })
}

export async function scheduleView(
  deps: WorkspaceWorkSchedulesDeps,
  row: ScheduleRow,
): Promise<WorkScheduleView> {
  const work =
    row.latestWorkId === undefined
      ? undefined
      : await getWork(managementDb(deps.env.MANAGEMENT_DB), row.latestWorkId)
  return {
    scheduleId: row.scheduleId,
    workspaceId: row.workspaceId,
    sourceMessageId: row.sourceMessageId,
    assigneeAgentId: row.assigneeAgentId,
    title: row.title,
    context: row.context,
    inputIds: row.inputIds,
    ...(row.allowedTools === undefined ? {} : { allowedTools: row.allowedTools }),
    everySeconds: row.everySeconds,
    startAt: row.startAt,
    maxExecutions: row.maxExecutions,
    executions: row.executions,
    state: row.state,
    ...(row.state === 'active' && row.nextDue !== undefined ? { nextDue: row.nextDue } : {}),
    ...(row.latestWorkId === undefined ? {} : { latestWorkId: row.latestWorkId }),
    ...(row.latestRequestId === undefined ? {} : { latestRequestId: row.latestRequestId }),
    ...(work === undefined ? {} : { latestWorkStatus: work.status }),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function scheduleCall(deps: WorkspaceWorkSchedulesDeps) {
  return {
    env: deps.env,
    db: managementDb(deps.env.MANAGEMENT_DB),
    models: createAgentModels(),
    source: 'system' as const,
    now: Date.now(),
  }
}

export async function scheduleAssignee(
  deps: WorkspaceWorkSchedulesDeps,
  db: LocalDb,
  row: ScheduleRow,
) {
  const state = workspaceState(db)
  if (state === undefined || state.status !== 'active') return undefined
  if (!state.memberIds.includes(row.assigneeAgentId)) return undefined
  if ((state.memberGenerations[row.assigneeAgentId] ?? 1) !== row.memberGeneration) {
    return undefined
  }
  const agent = await findAgentById(managementDb(deps.env.MANAGEMENT_DB), row.assigneeAgentId)
  return agent?.kind === 'working' && agent.status === 'active' ? agent : undefined
}

export async function scheduleEligible(
  deps: WorkspaceWorkSchedulesDeps,
  db: LocalDb,
  row: ScheduleRow,
): Promise<boolean> {
  return (await scheduleAssignee(deps, db, row)) !== undefined
}
