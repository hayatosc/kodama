import { parseEnum, prepareQuery } from '../lib/reylo.ts'
import type { ManagementDb } from './db.ts'
import type { WorkReportState, WorkStatus, WorkView } from '../protocol.ts'
import { queries } from './queries/index.ts'

const WORK_REPORT_STATES = ['none', 'pending', 'published', 'retryable', 'rejected'] as const

const WORK_STATUSES = [
  'queued',
  'running',
  'waiting_input',
  'waiting_approval',
  'paused',
  'completed',
  'failed',
  'cancelled',
] as const

interface WorkRow {
  workId: string
  workspaceId: string
  sourceAgentId: string
  sourceMessageId: string
  sourceRequestId: string
  assigneeAgentId: string
  title: string
  context: string
  sourceContent: string
  workspaceRevision: number
  memberGeneration: number
  inputIdsJson: string
  allowedToolsJson: string | null
  status: string
  submissionId: number | null
  error: string | null
  reportState: string
  reportText: string | null
  reportMessageId: string | null
  reportError: string | null
  revision: number
  createdAt: number
  updatedAt: number
}

export interface WorkRecord extends WorkView {
  submissionId?: number
  sourceContent: string
  workspaceRevision: number
  memberGeneration: number
  allowedTools?: string[]
  reportText?: string
}

function parseRow(row: WorkRow): WorkRecord {
  const parsed: unknown = JSON.parse(row.inputIdsJson)
  const inputIds = Array.isArray(parsed)
    ? parsed.filter((item): item is string => typeof item === 'string')
    : []
  const allowedParsed: unknown =
    row.allowedToolsJson === null ? undefined : JSON.parse(row.allowedToolsJson)
  const allowedTools = Array.isArray(allowedParsed)
    ? allowedParsed.filter((item): item is string => typeof item === 'string')
    : undefined
  return {
    workId: row.workId,
    workspaceId: row.workspaceId,
    sourceAgentId: row.sourceAgentId,
    sourceMessageId: row.sourceMessageId,
    sourceRequestId: row.sourceRequestId,
    assigneeAgentId: row.assigneeAgentId,
    title: row.title,
    context: row.context,
    sourceContent: row.sourceContent,
    workspaceRevision: row.workspaceRevision,
    memberGeneration: row.memberGeneration,
    inputIds,
    ...(allowedTools === undefined ? {} : { allowedTools }),
    status: parseEnum(WORK_STATUSES, row.status, 'work status'),
    ...(row.submissionId === null ? {} : { submissionId: row.submissionId }),
    ...(row.error === null ? {} : { error: row.error }),
    reportState: parseEnum(
      ['none', 'pending', 'published', 'retryable', 'rejected'] as const,
      row.reportState,
      'report state',
    ),
    ...(row.reportText === null ? {} : { reportText: row.reportText }),
    ...(row.reportMessageId === null ? {} : { reportMessageId: row.reportMessageId }),
    ...(row.reportError === null ? {} : { reportError: row.reportError }),
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export async function getWork(db: ManagementDb, workId: string): Promise<WorkRecord | undefined> {
  const row = await queries.getWork.run(db, { workId })
  return row === null ? undefined : parseRow(row)
}

export async function getWorkByRequest(
  db: ManagementDb,
  workspaceId: string,
  sourceRequestId: string,
): Promise<WorkRecord | undefined> {
  const row = await queries.getWorkByRequest.run(db, { workspaceId, sourceRequestId })
  return row === null ? undefined : parseRow(row)
}

export async function insertWork(db: ManagementDb, work: WorkRecord): Promise<boolean> {
  const result = await prepareQuery(db, queries.insertWork, {
    workId: work.workId,
    workspaceId: work.workspaceId,
    sourceAgentId: work.sourceAgentId,
    sourceMessageId: work.sourceMessageId,
    sourceRequestId: work.sourceRequestId,
    assigneeAgentId: work.assigneeAgentId,
    title: work.title,
    context: work.context,
    sourceContent: work.sourceContent,
    workspaceRevision: work.workspaceRevision,
    memberGeneration: work.memberGeneration,
    inputIdsJson: JSON.stringify(work.inputIds),
    allowedToolsJson: work.allowedTools === undefined ? null : JSON.stringify(work.allowedTools),
    createdAt: work.createdAt,
    updatedAt: work.updatedAt,
  }).run()
  return result.meta.changes === 1
}

export async function updateWorkStatus(
  db: ManagementDb,
  workId: string,
  expectedRevision: number,
  status: WorkStatus,
  now: number,
  submissionId?: number,
  error?: string,
): Promise<boolean> {
  const result = await prepareQuery(db, queries.updateWorkStatus, {
    workId,
    status,
    submissionId: submissionId ?? null,
    error: error ?? null,
    expectedRevision,
    updatedAt: now,
  }).run()
  return result.meta.changes === 1
}

export async function updateWorkReport(
  db: ManagementDb,
  workId: string,
  expectedRevision: number,
  report: { state: string; text?: string; messageId?: string; error?: string; complete?: boolean },
  now: number,
): Promise<boolean> {
  const result = await prepareQuery(db, queries.updateWorkReport, {
    workId,
    reportState: report.state,
    reportText: report.text ?? null,
    reportMessageId: report.messageId ?? null,
    reportError: report.error ?? null,
    complete: report.complete === true ? 1 : 0,
    expectedRevision,
    updatedAt: now,
  }).run()
  return result.meta.changes === 1
}

export async function listWorksForUsageAfter(db: ManagementDb, cursor: string, limit: number) {
  return queries.listWorksForUsageAfter.run(db, { cursor, limit })
}

export async function listWorksForUsageWrap(db: ManagementDb, cursor: string, limit: number) {
  return queries.listWorksForUsageWrap.run(db, { cursor, limit })
}

export async function updateWorkStatusGuarded(
  db: ManagementDb,
  workId: string,
  expectedRevision: number,
  status: WorkStatus,
  now: number,
  submissionId?: number,
  error?: string,
): Promise<boolean> {
  const result = await prepareQuery(db, queries.updateWorkStatusGuarded, {
    workId,
    status,
    submissionId: submissionId ?? null,
    error: error ?? null,
    expectedRevision,
    updatedAt: now,
  }).run()
  return result.meta.changes === 1
}

export function isWaiting(status: string): boolean {
  return status === 'waiting_input' || status === 'waiting_approval'
}

/** The active workspaces with work that cannot go on without the operator. */
export async function listWaitingWorkWorkspaces(db: ManagementDb): Promise<string[]> {
  const rows = await queries.listWaitingWorkWorkspaces.run(db, {})
  return rows.map(({ workspaceId }) => workspaceId)
}

export async function listWorkLinksByWorkspace(db: ManagementDb, workspaceId: string) {
  return queries.listWorkLinksByWorkspace.run(db, { workspaceId })
}

export interface WorkOperationRow {
  workId: string
  requestId: string
  action: string
  payloadHash: string
  resultJson: string
}

export async function getWorkOperation(
  db: ManagementDb,
  workId: string,
  requestId: string,
): Promise<WorkOperationRow | undefined> {
  const row = await queries.getWorkOperation.run(db, { workId, requestId })
  return row ?? undefined
}

export async function reserveWorkOperation(
  db: ManagementDb,
  operation: WorkOperationRow,
): Promise<boolean> {
  const result = await prepareQuery(db, queries.reserveWorkOperation, {
    workId: operation.workId,
    requestId: operation.requestId,
    action: operation.action,
    payloadHash: operation.payloadHash,
    createdAt: Date.now(),
  }).run()
  return result.meta.changes === 1
}

export async function finishWorkOperation(
  db: ManagementDb,
  workId: string,
  requestId: string,
  resultJson: string,
): Promise<void> {
  await queries.finishWorkOperation.run(db, { workId, requestId, resultJson })
}

export async function listWorkIdsByAssigneePage(
  db: ManagementDb,
  assigneeAgentId: string,
  after: string,
  limit: number,
): Promise<string[]> {
  const rows = await queries.listWorkIdsByAssigneePage.run(db, {
    assigneeAgentId,
    after,
    limit,
  })
  return rows.map((row) => row.workId)
}

export async function deleteWork(db: ManagementDb, workId: string): Promise<void> {
  await queries.deleteWork.run(db, { workId })
}

export async function listPendingWorkOperations(db: ManagementDb, workId: string) {
  return queries.listPendingWorkOperations.run(db, { workId })
}

export async function saveWorkSubmission(
  db: ManagementDb,
  workId: string,
  expectedRevision: number,
  submissionId: number,
  now: number,
): Promise<boolean> {
  const result = await prepareQuery(db, queries.updateWorkSubmission, {
    workId,
    expectedRevision,
    submissionId,
    updatedAt: now,
  }).run()
  return result.meta.changes === 1
}

export interface WorkMetadata {
  workId: string
  workspaceId: string
  sourceAgentId: string
  sourceMessageId: string
  sourceRequestId: string
  assigneeAgentId: string
  title: string
  workspaceRevision: number
  memberGeneration: number
  status: WorkStatus
  submissionId?: number
  error?: string
  reportState?: WorkReportState
  reportMessageId?: string
  reportError?: string
  revision: number
  createdAt: number
  updatedAt: number
}

export async function getWorksByIds(
  db: ManagementDb,
  workIds: readonly string[],
): Promise<WorkMetadata[]> {
  if (workIds.length === 0) return []
  const rows = await queries.getWorksByIds.run(db, { workIdsJson: JSON.stringify(workIds) })
  return rows.map((row) => ({
    workId: row.workId,
    workspaceId: row.workspaceId,
    sourceAgentId: row.sourceAgentId,
    sourceMessageId: row.sourceMessageId,
    sourceRequestId: row.sourceRequestId,
    assigneeAgentId: row.assigneeAgentId,
    title: row.title,
    workspaceRevision: row.workspaceRevision,
    memberGeneration: row.memberGeneration,
    status: parseEnum(WORK_STATUSES, row.status, 'work status'),
    ...(row.submissionId === null ? {} : { submissionId: row.submissionId }),
    ...(row.error === null ? {} : { error: row.error }),
    ...(row.reportState === null
      ? {}
      : { reportState: parseEnum(WORK_REPORT_STATES, row.reportState, 'work report state') }),
    ...(row.reportMessageId === null ? {} : { reportMessageId: row.reportMessageId }),
    ...(row.reportError === null ? {} : { reportError: row.reportError }),
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }))
}
