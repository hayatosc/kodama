import type { WorkScheduleState } from '../../protocol.ts'
import type { LocalDb } from './local.ts'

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
  lastCommandRequestId?: string
  lastCommandAction?: string
  createdAt: number
  updatedAt: number
}

type Raw = {
  schedule_id: string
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
  state: WorkScheduleState
  next_due: number | null
  latest_work_id: string | null
  latest_request_id: string | null
  last_command_request_id: string | null
  last_command_action: string | null
  created_at: number
  updated_at: number
}

function parse(row: Raw): ScheduleRow {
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
    inputIds: JSON.parse(row.input_ids_json) as string[],
    ...(row.allowed_tools_json === null
      ? {}
      : { allowedTools: JSON.parse(row.allowed_tools_json) as string[] }),
    everySeconds: row.every_seconds,
    startAt: row.start_at,
    maxExecutions: row.max_executions,
    executions: row.executions,
    state: row.state,
    ...(row.next_due === null ? {} : { nextDue: row.next_due }),
    ...(row.latest_work_id === null ? {} : { latestWorkId: row.latest_work_id }),
    ...(row.latest_request_id === null ? {} : { latestRequestId: row.latest_request_id }),
    ...(row.last_command_request_id === null
      ? {}
      : { lastCommandRequestId: row.last_command_request_id }),
    ...(row.last_command_action === null ? {} : { lastCommandAction: row.last_command_action }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function getWorkSchedule(db: LocalDb, workspaceId: string, scheduleId: string) {
  const row = db.sql
    .exec<Raw>(
      'SELECT * FROM workspace_work_schedules WHERE workspace_id = ? AND schedule_id = ?',
      workspaceId,
      scheduleId,
    )
    .toArray()[0]
  return row === undefined ? undefined : parse(row)
}

export function getWorkScheduleByRequest(db: LocalDb, workspaceId: string, requestId: string) {
  const row = db.sql
    .exec<Raw>(
      'SELECT * FROM workspace_work_schedules WHERE workspace_id = ? AND request_id = ?',
      workspaceId,
      requestId,
    )
    .toArray()[0]
  return row === undefined ? undefined : parse(row)
}

export function listWorkSchedules(db: LocalDb, workspaceId: string) {
  return db.sql
    .exec<Raw>(
      'SELECT * FROM workspace_work_schedules WHERE workspace_id = ? ORDER BY created_at DESC, schedule_id DESC',
      workspaceId,
    )
    .toArray()
    .map(parse)
}

export function listDueWorkSchedules(db: LocalDb, workspaceId: string, now: number) {
  return db.sql
    .exec<Raw>(
      "SELECT * FROM workspace_work_schedules WHERE workspace_id = ? AND state = 'active' AND next_due IS NOT NULL AND next_due <= ? ORDER BY next_due ASC LIMIT 20",
      workspaceId,
      now,
    )
    .toArray()
    .map(parse)
}

export function insertWorkSchedule(db: LocalDb, row: ScheduleRow): void {
  db.sql.exec(
    `INSERT INTO workspace_work_schedules (schedule_id, workspace_id, request_id, payload_hash, source_message_id, assignee_agent_id, member_generation, title, context, input_ids_json, allowed_tools_json, every_seconds, start_at, max_executions, executions, state, next_due, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.scheduleId,
    row.workspaceId,
    row.requestId,
    row.payloadHash,
    row.sourceMessageId,
    row.assigneeAgentId,
    row.memberGeneration,
    row.title,
    row.context,
    JSON.stringify(row.inputIds),
    row.allowedTools === undefined ? null : JSON.stringify(row.allowedTools),
    row.everySeconds,
    row.startAt,
    row.maxExecutions,
    row.executions,
    row.state,
    row.nextDue ?? null,
    row.createdAt,
    row.updatedAt,
  )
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
    lastCommandRequestId?: string
    lastCommandAction?: string
    updatedAt: number
  },
): void {
  const current = getWorkSchedule(db, workspaceId, scheduleId)
  if (current === undefined) return
  db.sql.exec(
    `UPDATE workspace_work_schedules SET state = ?, executions = ?, next_due = ?, latest_work_id = ?, latest_request_id = ?, last_command_request_id = ?, last_command_action = ?, updated_at = ? WHERE workspace_id = ? AND schedule_id = ?`,
    patch.state ?? current.state,
    patch.executions ?? current.executions,
    patch.nextDue === undefined ? (current.nextDue ?? null) : patch.nextDue,
    patch.latestWorkId === undefined ? (current.latestWorkId ?? null) : patch.latestWorkId,
    patch.latestRequestId === undefined ? (current.latestRequestId ?? null) : patch.latestRequestId,
    patch.lastCommandRequestId ?? current.lastCommandRequestId ?? null,
    patch.lastCommandAction ?? current.lastCommandAction ?? null,
    patch.updatedAt,
    workspaceId,
    scheduleId,
  )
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

export function getScheduleOccurrenceByDue(db: LocalDb, scheduleId: string, dueAt: number) {
  const row = db.sql
    .exec<{
      occurrence_id: string
      schedule_id: string
      workspace_id: string
      due_at: number
      request_id: string
      work_id: string | null
      state: 'queued' | 'started' | 'failed'
    }>(
      'SELECT * FROM workspace_work_schedule_occurrences WHERE schedule_id = ? AND due_at = ?',
      scheduleId,
      dueAt,
    )
    .toArray()[0]
  if (row === undefined) return undefined
  return {
    occurrenceId: row.occurrence_id,
    scheduleId: row.schedule_id,
    workspaceId: row.workspace_id,
    dueAt: row.due_at,
    requestId: row.request_id,
    ...(row.work_id === null ? {} : { workId: row.work_id }),
    state: row.state,
  } satisfies OccurrenceRow
}

export function insertScheduleOccurrence(db: LocalDb, row: OccurrenceRow, now: number): boolean {
  const existing = getScheduleOccurrenceByDue(db, row.scheduleId, row.dueAt)
  if (existing !== undefined) return false
  db.sql.exec(
    'INSERT INTO workspace_work_schedule_occurrences (occurrence_id, schedule_id, workspace_id, due_at, request_id, work_id, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    row.occurrenceId,
    row.scheduleId,
    row.workspaceId,
    row.dueAt,
    row.requestId,
    row.workId ?? null,
    row.state,
    now,
    now,
  )
  return true
}

export function updateScheduleOccurrence(
  db: LocalDb,
  occurrenceId: string,
  patch: { state?: OccurrenceRow['state']; workId?: string | null; updatedAt: number },
): void {
  const row = db.sql
    .exec<{ state: OccurrenceRow['state']; work_id: string | null }>(
      'SELECT state, work_id FROM workspace_work_schedule_occurrences WHERE occurrence_id = ?',
      occurrenceId,
    )
    .toArray()[0]
  if (row === undefined) return
  db.sql.exec(
    'UPDATE workspace_work_schedule_occurrences SET state = ?, work_id = ?, updated_at = ? WHERE occurrence_id = ?',
    patch.state ?? row.state,
    patch.workId === undefined ? row.work_id : patch.workId,
    patch.updatedAt,
    occurrenceId,
  )
}
