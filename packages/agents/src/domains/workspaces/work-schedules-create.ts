import { WORK_ALLOWED_TOOLS } from '../../protocol/tool-policy.ts'
import type {
  WorkScheduleCreateRequest,
  WorkScheduleView,
  WorkspaceFileView,
} from '../../protocol.ts'
import { sha256Hex } from '../../shared/hash.ts'
import { stableArgsJson } from '../../shared/stable-args-json.ts'
import { uuidv7 } from '../../shared/uuid.ts'
import { WORK_SCHEDULE_MAX_EXECUTIONS } from '../../protocol/work.ts'
import { normalizeSchedule, nextAfter } from '../agent/scheduling/schedule-spec.ts'
import { managementDb } from '../registry/db.ts'
import { findAgentById } from '../registry/registry-db.ts'
import {
  getWorkScheduleByRequest,
  insertWorkSchedule,
  listWorkSchedules,
  type ScheduleRow,
} from './storage/schedules.ts'
import { workspaceMessageById, workspaceState } from './storage/workspace.ts'
import { scheduleView, type WorkspaceWorkSchedulesDeps } from './work-schedules-shared.ts'

export async function createWorkSchedule(
  deps: WorkspaceWorkSchedulesDeps,
  request: WorkScheduleCreateRequest,
): Promise<WorkScheduleView> {
  const db = await deps.local
  const state = workspaceState(db)
  if (state === undefined || state.status !== 'active') throw new TypeError('workspace_unavailable')
  const source = workspaceMessageById(db, request.sourceMessageId)
  if (source === undefined || source.actorKind !== 'operator') {
    throw new TypeError('work_source_not_operator')
  }
  if (!state.memberIds.includes(request.assigneeAgentId)) {
    throw new TypeError('work_assignee_unavailable')
  }
  const generation = state.memberGenerations[request.assigneeAgentId] ?? 1
  const agent = await findAgentById(managementDb(deps.env.MANAGEMENT_DB), request.assigneeAgentId)
  if (agent === undefined || agent.kind !== 'working' || agent.status !== 'active') {
    throw new TypeError('work_assignee_unavailable')
  }
  const allowedTools =
    request.allowedTools === undefined ? undefined : [...new Set(request.allowedTools)].sort()
  if (allowedTools?.some((tool) => !WORK_ALLOWED_TOOLS.has(tool))) {
    throw new TypeError('work_tool_forbidden')
  }
  const inputIds = [...new Set(request.inputIds ?? [])]
  const payloadHash = await sha256Hex(
    stableArgsJson({
      workspaceId: request.workspaceId,
      sourceMessageId: request.sourceMessageId,
      assigneeAgentId: request.assigneeAgentId,
      title: request.title,
      context: request.context ?? '',
      inputIds,
      allowedTools: allowedTools ?? null,
      everySeconds: request.everySeconds,
      startAt: request.startAt ?? 0,
      maxExecutions: request.maxExecutions ?? WORK_SCHEDULE_MAX_EXECUTIONS,
    }),
  )
  const latestState = workspaceState(db)
  if (latestState === undefined || latestState.status !== 'active') {
    throw new TypeError('workspace_unavailable')
  }
  if (
    !latestState.memberIds.includes(request.assigneeAgentId) ||
    (latestState.memberGenerations[request.assigneeAgentId] ?? 1) !== generation
  ) {
    throw new TypeError('work_assignee_unavailable')
  }
  const existing = getWorkScheduleByRequest(db, state.workspaceId, request.requestId)
  if (existing !== undefined) {
    if (existing.payloadHash !== payloadHash) throw new Error('work_schedule_conflict')
    return scheduleView(deps, existing)
  }
  let resolvedInputs: WorkspaceFileView[] = []
  if (inputIds.length > 0) {
    try {
      resolvedInputs = await deps.resolveWorkInputs(inputIds)
    } catch (error) {
      if (error instanceof Error && error.message.includes('workspace_file_unavailable')) {
        throw new TypeError('work_inputs_unavailable')
      }
      throw error
    }
  }
  const afterInputs = workspaceState(db)
  if (afterInputs === undefined || afterInputs.status !== 'active') {
    throw new TypeError('workspace_unavailable')
  }
  if (
    !afterInputs.memberIds.includes(request.assigneeAgentId) ||
    (afterInputs.memberGenerations[request.assigneeAgentId] ?? 1) !== generation
  ) {
    throw new TypeError('work_assignee_unavailable')
  }
  const raced = getWorkScheduleByRequest(db, state.workspaceId, request.requestId)
  if (raced !== undefined) {
    if (raced.payloadHash !== payloadHash) throw new Error('work_schedule_conflict')
    return scheduleView(deps, raced)
  }
  const now = Date.now()
  if (request.startAt !== undefined && request.startAt <= now) {
    throw new TypeError('work_schedule_start_expired')
  }
  const schedule = normalizeSchedule(
    {
      kind: 'interval',
      every_seconds: request.everySeconds,
      ...(request.startAt === undefined
        ? {}
        : { start_at: new Date(request.startAt).toISOString() }),
    },
    now,
  )
  const firstDue = nextAfter(schedule, now)
  if (firstDue === undefined) throw new TypeError('schedule_empty')
  if (resolvedInputs.some((file) => file.expiresAt <= firstDue)) {
    throw new TypeError('work_inputs_unavailable')
  }
  const row: ScheduleRow = {
    scheduleId: uuidv7(now),
    workspaceId: state.workspaceId,
    requestId: request.requestId,
    payloadHash,
    sourceMessageId: request.sourceMessageId,
    assigneeAgentId: request.assigneeAgentId,
    memberGeneration: generation,
    title: request.title,
    context: request.context ?? '',
    inputIds,
    ...(allowedTools === undefined ? {} : { allowedTools }),
    everySeconds: request.everySeconds,
    startAt: request.startAt ?? firstDue,
    maxExecutions: request.maxExecutions ?? WORK_SCHEDULE_MAX_EXECUTIONS,
    executions: 0,
    state: 'active',
    nextDue: firstDue,
    createdAt: now,
    updatedAt: now,
  }
  insertWorkSchedule(db, row)
  await deps.scheduleRetry(firstDue)
  deps.publishSchedule(state.workspaceId, row.scheduleId)
  return scheduleView(deps, row)
}
export async function listWorkScheduleViews(
  deps: WorkspaceWorkSchedulesDeps,
): Promise<WorkScheduleView[]> {
  const db = await deps.local
  const state = workspaceState(db)
  if (state === undefined) return []
  return Promise.all(listWorkSchedules(db, state.workspaceId).map((row) => scheduleView(deps, row)))
}
