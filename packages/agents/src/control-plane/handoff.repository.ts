import * as v from 'valibot'
import { parseEnum, prepareQuery } from '../lib/reylo.ts'
import { auditIgnoreStatement, findAuditByOpId, type AuditEntry } from './audit.repository.ts'
import type { ManagementDb } from './db.ts'
import type { HandoffNewWorkspace, HandoffView } from '../protocol.ts'
import { queries } from './queries/index.ts'

export interface HandoffRecord extends HandoffView {
  mainAgentId: string
  mainGeneration: number
}

const HandoffStates = ['proposed', 'sending', 'opened', 'sent', 'dismissed', 'failed'] as const
const HandoffActions = ['open', 'send'] as const
const StringArraySchema = v.array(v.string())
const NewWorkspaceSchema = v.object({
  name: v.string(),
  instructions: v.optional(v.string()),
  memberIds: v.array(v.string()),
}) satisfies v.GenericSchema<unknown, HandoffNewWorkspace>

function parseJson<T>(schema: v.GenericSchema<unknown, T>, value: string): T {
  return v.parse(schema, JSON.parse(value))
}

function parseRow(row: {
  handoffKey: string
  sourceAgentId: string
  sourceRequestId: string
  sourceSubmissionIdsJson: string
  mainAgentId: string
  mainGeneration: number
  state: string
  action: string
  candidateWorkspaceIdsJson: string
  selectedWorkspaceId: string | null
  newWorkspaceJson: string | null
  requestText: string
  summary: string | null
  resultWorkspaceId: string | null
  resultMessageId: string | null
  destinationLink: string | null
  error: string | null
  revision: number
  createdAt: number
  updatedAt: number
}): HandoffRecord {
  const candidateWorkspaceIds = parseJson(StringArraySchema, row.candidateWorkspaceIdsJson)
  const sourceSubmissionIds = parseJson(StringArraySchema, row.sourceSubmissionIdsJson)
  const newWorkspace =
    row.newWorkspaceJson === null ? undefined : parseJson(NewWorkspaceSchema, row.newWorkspaceJson)
  return {
    handoffKey: row.handoffKey,
    sourceAgentId: row.sourceAgentId,
    sourceRequestId: row.sourceRequestId,
    sourceSubmissionIds,
    mainAgentId: row.mainAgentId,
    mainGeneration: row.mainGeneration,
    state: parseEnum(HandoffStates, row.state, 'handoff state'),
    action: parseEnum(HandoffActions, row.action, 'handoff action'),
    candidateWorkspaceIds,
    ...(row.selectedWorkspaceId === null ? {} : { selectedWorkspaceId: row.selectedWorkspaceId }),
    ...(newWorkspace === undefined ? {} : { newWorkspace }),
    requestText: row.requestText,
    ...(row.summary === null ? {} : { summary: row.summary }),
    ...(row.resultWorkspaceId === null ? {} : { resultWorkspaceId: row.resultWorkspaceId }),
    ...(row.resultMessageId === null ? {} : { resultMessageId: row.resultMessageId }),
    ...(row.destinationLink === null ? {} : { destinationLink: row.destinationLink }),
    ...(row.error === null ? {} : { error: row.error }),
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export async function getHandoff(
  db: ManagementDb,
  key: string,
): Promise<HandoffRecord | undefined> {
  const row = await queries.getHandoff.run(db, { handoffKey: key })
  return row === null ? undefined : parseRow(row)
}

export async function listHandoffsBySource(
  db: ManagementDb,
  sourceAgentId: string,
  sourceRequestId: string,
): Promise<HandoffRecord[]> {
  const rows = await queries.listHandoffsBySource.run(db, { sourceAgentId, sourceRequestId })
  return rows.map(parseRow)
}

export async function listHandoffsBySourceRequests(
  db: ManagementDb,
  sourceAgentId: string,
  requestIds: readonly string[],
): Promise<HandoffRecord[]> {
  if (requestIds.length === 0) return []
  const rows = await queries.listHandoffsBySourceRequests.run(db, {
    sourceAgentId,
    requestIdsJson: JSON.stringify(requestIds),
  })
  return rows.map(parseRow)
}

export async function insertHandoff(db: ManagementDb, record: HandoffRecord): Promise<boolean> {
  const result = await prepareQuery(db, queries.insertHandoff, {
    handoffKey: record.handoffKey,
    sourceAgentId: record.sourceAgentId,
    sourceRequestId: record.sourceRequestId,
    sourceSubmissionIdsJson: JSON.stringify(record.sourceSubmissionIds),
    mainAgentId: record.mainAgentId,
    mainGeneration: record.mainGeneration,
    state: record.state,
    action: record.action,
    candidateWorkspaceIdsJson: JSON.stringify(record.candidateWorkspaceIds),
    selectedWorkspaceId: record.selectedWorkspaceId ?? null,
    newWorkspaceJson:
      record.newWorkspace === undefined ? null : JSON.stringify(record.newWorkspace),
    requestText: record.requestText,
    summary: record.summary ?? null,
    receiptMessageId: null,
    resultWorkspaceId: record.resultWorkspaceId ?? null,
    resultMessageId: record.resultMessageId ?? null,
    destinationLink: record.destinationLink ?? null,
    error: record.error ?? null,
    revision: record.revision,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }).run()
  return result.meta.changes === 1
}

export async function updateHandoff(
  db: ManagementDb,
  record: HandoffRecord,
  expectedRevision: number,
): Promise<boolean> {
  const result = await prepareQuery(db, queries.updateHandoff, {
    handoffKey: record.handoffKey,
    sourceSubmissionIdsJson: JSON.stringify(record.sourceSubmissionIds),
    state: record.state,
    action: record.action,
    candidateWorkspaceIdsJson: JSON.stringify(record.candidateWorkspaceIds),
    selectedWorkspaceId: record.selectedWorkspaceId ?? null,
    newWorkspaceJson:
      record.newWorkspace === undefined ? null : JSON.stringify(record.newWorkspace),
    requestText: record.requestText,
    summary: record.summary ?? null,
    receiptMessageId: null,
    resultWorkspaceId: record.resultWorkspaceId ?? null,
    resultMessageId: record.resultMessageId ?? null,
    destinationLink: record.destinationLink ?? null,
    error: record.error ?? null,
    revision: record.revision,
    updatedAt: record.updatedAt,
    expectedRevision,
  }).run()
  return result.meta.changes === 1
}

export async function otherActiveWorkspaceNames(
  db: ManagementDb,
  excludeId: string,
): Promise<string[]> {
  const rows = await queries.listOtherActiveWorkspaceNames.run(db, { excludeId })
  return rows.map((row) => row.name)
}

/** Bind one operator directive to one handoff. False means another handoff already used it. */
export async function claimDirective(
  db: ManagementDb,
  directive: { sourceAgentId: string; sourceRequestId: string; handoffKey: string },
  source: AuditEntry['source'],
  now: number,
): Promise<boolean> {
  const opId = `handoff.confirm:${directive.sourceAgentId}:${directive.sourceRequestId}`
  await auditIgnoreStatement(db, {
    opId,
    at: now,
    source,
    action: 'handoff.confirm',
    targetKind: 'agent',
    targetId: directive.sourceAgentId,
    detail: { handoffKey: directive.handoffKey },
  }).run()
  const claim = await findAuditByOpId(db, opId)
  return (
    claim !== undefined && claim.detailJson === JSON.stringify({ handoffKey: directive.handoffKey })
  )
}
