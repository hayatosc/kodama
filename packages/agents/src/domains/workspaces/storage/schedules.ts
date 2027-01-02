import type { WorkScheduleState } from '../../../protocol.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import { queries } from '../../object-storage/queries/index.ts'

export interface ScheduleRow {
  scheduleId: string
  workspaceId: string
  requestId: string
  payloadHash: string
  sourceMessageId: string
  assigneeAgentId: string
  memberGeneration: number
  title: string
  context: string
  inputIds: string[]
  allowedTools?: string[]
  everySeconds: number
  startAt: number
  maxExecutions: number
  executions: number
  state: WorkScheduleState
  nextDue?: number
  latestWorkId?: string
  latestRequestId?: string
  createdAt: number
  updatedAt: number
}

type Raw = {
  schedule_id: string | null
  workspace_id: string
  request_id: string
  payload_hash: string
  source_message_id: string
  assignee_agent_id: string
  member_generation: number
  title: string
  context: string
  input_ids_json: string
  allowed_tools_json: string | null
  every_seconds: number
  start_at: number
  max_executions: number
  executions: number
  state: string
  next_due: number | null
  latest_work_id: string | null
  latest_request_id: string | null
  created_at: number
  updated_at: number
}

function parseStringArray(raw: string): string[] {
  const value: unknown = JSON.parse(raw)
  if (!Array.isArray(value) || !value.every((item): item is string => typeof item === 'string')) {
    throw new Error('workspace_schedule_corrupt')
  }
  return value
}

function parseState(value: string): WorkScheduleState {
  if (
    value !== 'active' &&
    value !== 'paused' &&
    value !== 'suspended' &&
    value !== 'cancelled' &&
    value !== 'exhausted'
  ) {
    throw new Error('workspace_schedule_corrupt')
  }
  return value
}

function parse(row: Raw): ScheduleRow {
  if (row.schedule_id === null) throw new Error('workspace_schedule_corrupt')
  return {
    scheduleId: row.schedule_id,
    workspaceId: row.workspace_id,
    requestId: row.request_id,
    payloadHash: row.payload_hash,
    sourceMessageId: row.source_message_id,
    assigneeAgentId: row.assignee_agent_id,
    memberGeneration: row.member_generation,
    title: row.title,
    context: row.context,
    inputIds: parseStringArray(row.input_ids_json),
    ...(row.allowed_tools_json === null
      ? {}
      : { allowedTools: parseStringArray(row.allowed_tools_json) }),
    everySeconds: row.every_seconds,
    startAt: row.start_at,
    maxExecutions: row.max_executions,
    executions: row.executions,
    state: parseState(row.state),
    ...(row.next_due === null ? {} : { nextDue: row.next_due }),
    ...(row.latest_work_id === null ? {} : { latestWorkId: row.latest_work_id }),
    ...(row.latest_request_id === null ? {} : { latestRequestId: row.latest_request_id }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function getWorkSchedule(db: LocalDb, workspaceId: string, scheduleId: string) {
  const row = queries.getWorkSchedule.runSync(db.sql, { workspaceId, scheduleId })
  return row === null ? undefined : parse(row)
}

export function getWorkScheduleByRequest(db: LocalDb, workspaceId: string, requestId: string) {
  const row = queries.getWorkScheduleByRequest.runSync(db.sql, { workspaceId, requestId })
  return row === null ? undefined : parse(row)
}

export function listWorkSchedules(db: LocalDb, workspaceId: string) {
  return queries.listWorkSchedules.runSync(db.sql, { workspaceId }).map(parse)
}

export function listDueWorkSchedules(db: LocalDb, workspaceId: string, now: number) {
  return queries.listDueWorkSchedules.runSync(db.sql, { workspaceId, now }).map(parse)
}

export function insertWorkSchedule(db: LocalDb, row: ScheduleRow): void {
  queries.insertWorkSchedule.runSync(db.sql, {
    scheduleId: row.scheduleId,
    workspaceId: row.workspaceId,
    requestId: row.requestId,
    payloadHash: row.payloadHash,
    sourceMessageId: row.sourceMessageId,
    assigneeAgentId: row.assigneeAgentId,
    memberGeneration: row.memberGeneration,
    title: row.title,
    context: row.context,
    inputIdsJson: JSON.stringify(row.inputIds),
    allowedToolsJson: row.allowedTools === undefined ? null : JSON.stringify(row.allowedTools),
    everySeconds: row.everySeconds,
    startAt: row.startAt,
    maxExecutions: row.maxExecutions,
    executions: row.executions,
    state: row.state,
    nextDue: row.nextDue ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  })
}

export function updateWorkSchedule(
  db: LocalDb,
  workspaceId: string,
  scheduleId: string,
  patch: {
    state?: WorkScheduleState
    executions?: number
    nextDue?: number | null
    latestWorkId?: string | null
    latestRequestId?: string | null
    updatedAt: number
  },
): void {
  const current = getWorkSchedule(db, workspaceId, scheduleId)
  if (current === undefined) return
  queries.updateWorkSchedule.runSync(db.sql, {
    workspaceId,
    scheduleId,
    state: patch.state ?? current.state,
    executions: patch.executions ?? current.executions,
    nextDue: patch.nextDue === undefined ? (current.nextDue ?? null) : patch.nextDue,
    latestWorkId:
      patch.latestWorkId === undefined ? (current.latestWorkId ?? null) : patch.latestWorkId,
    latestRequestId:
      patch.latestRequestId === undefined
        ? (current.latestRequestId ?? null)
        : patch.latestRequestId,
    updatedAt: patch.updatedAt,
  })
}

export interface OccurrenceRow {
  occurrenceId: string
  scheduleId: string
  workspaceId: string
  dueAt: number
  requestId: string
  workId?: string
  state: 'queued' | 'started' | 'failed'
}

type RawOccurrence = {
  occurrence_id: string | null
  schedule_id: string
  workspace_id: string
  due_at: number
  request_id: string
  work_id: string | null
  state: string
}

function parseOccurrenceState(value: string): OccurrenceRow['state'] {
  if (value !== 'queued' && value !== 'started' && value !== 'failed') {
    throw new Error('workspace_schedule_corrupt')
  }
  return value
}

function parseOccurrence(row: RawOccurrence): OccurrenceRow {
  if (row.occurrence_id === null) throw new Error('workspace_schedule_corrupt')
  return {
    occurrenceId: row.occurrence_id,
    scheduleId: row.schedule_id,
    workspaceId: row.workspace_id,
    dueAt: row.due_at,
    requestId: row.request_id,
    ...(row.work_id === null ? {} : { workId: row.work_id }),
    state: parseOccurrenceState(row.state),
  }
}

export function getScheduleOccurrenceByDue(db: LocalDb, scheduleId: string, dueAt: number) {
  const row = queries.getWorkScheduleOccurrenceByDue.runSync(db.sql, { scheduleId, dueAt })
  return row === null ? undefined : parseOccurrence(row)
}

export function getScheduleOccurrence(db: LocalDb, occurrenceId: string) {
  const row = queries.getWorkScheduleOccurrence.runSync(db.sql, { occurrenceId })
  return row === null ? undefined : parseOccurrence(row)
}

export function insertScheduleOccurrence(db: LocalDb, row: OccurrenceRow, now: number): boolean {
  if (getScheduleOccurrenceByDue(db, row.scheduleId, row.dueAt) !== undefined) return false
  queries.insertWorkScheduleOccurrence.runSync(db.sql, {
    occurrenceId: row.occurrenceId,
    scheduleId: row.scheduleId,
    workspaceId: row.workspaceId,
    dueAt: row.dueAt,
    requestId: row.requestId,
    state: row.state,
    now,
  })
  return true
}

export function updateScheduleOccurrence(
  db: LocalDb,
  occurrenceId: string,
  patch: { state?: OccurrenceRow['state']; workId?: string | null; updatedAt: number },
): void {
  const row = getScheduleOccurrence(db, occurrenceId)
  if (row === undefined) return
  queries.updateWorkScheduleOccurrence.runSync(db.sql, {
    occurrenceId,
    state: patch.state ?? row.state,
    workId: patch.workId === undefined ? (row.workId ?? null) : patch.workId,
    updatedAt: patch.updatedAt,
  })
}

export interface ScheduleCommand {
  requestId: string
  workspaceId: string
  scheduleId: string
  action: 'pause' | 'resume' | 'cancel'
}

export function getWorkScheduleCommand(db: LocalDb, workspaceId: string, requestId: string) {
  const row = queries.getWorkScheduleCommand.runSync(db.sql, { workspaceId, requestId })
  if (row === null) return undefined
  const action = row.action
  if (action !== 'pause' && action !== 'resume' && action !== 'cancel') {
    throw new Error('workspace_schedule_corrupt')
  }
  return {
    requestId: row.request_id,
    workspaceId: row.workspace_id,
    scheduleId: row.schedule_id,
    action,
  }
}

export function insertWorkScheduleCommand(db: LocalDb, command: ScheduleCommand, now: number) {
  if (getWorkScheduleCommand(db, command.workspaceId, command.requestId) !== undefined) return false
  queries.insertWorkScheduleCommand.runSync(db.sql, {
    requestId: command.requestId,
    workspaceId: command.workspaceId,
    scheduleId: command.scheduleId,
    action: command.action,
    createdAt: now,
  })
  return true
}
