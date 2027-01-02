import * as v from 'valibot'
import { parseJsonValue, parseEnum } from '../../shared/reylo.ts'
import { workspaceObjectName } from '../../protocol/object-names.ts'
import type { WorkspaceStatus } from '../../protocol.ts'
import type { ManagementDb } from './db.ts'
import { queries } from './queries/index.ts'

const DIRECTORY_STATUSES = ['creating', 'active', 'archived'] as const

const memberIdsSchema = v.array(v.string())
const participationsSchema = v.record(
  v.string(),
  v.picklist(['proactive', 'normal', 'quiet', 'mentioned']),
)

export interface WorkspaceDirectoryRow {
  workspaceId: string
  objectName: string
  name: string
  instructions: string
  status: (typeof DIRECTORY_STATUSES)[number]
  memberIds: string[]
  participations: Record<string, 'proactive' | 'normal' | 'quiet' | 'mentioned'>
  projectionRevision: number
  lastMessageSeq: number
  readPosition: number
  activeTurnCount: number
  createRequestId: string
  createPayloadJson: string
  createdAt: number
  updatedAt: number
}

function parseDirectoryRow(row: {
  workspaceId: string
  objectName: string
  name: string
  instructions: string
  status: string
  memberIdsJson: string
  memberParticipationJson: string
  projectionRevision: number
  lastMessageSeq: number
  readPosition: number
  activeTurnCount: number
  createRequestId: string
  createPayloadJson: string
  createdAt: number
  updatedAt: number
}): WorkspaceDirectoryRow {
  const { memberIdsJson, memberParticipationJson, ...rest } = row
  return {
    ...rest,
    status: parseEnum(DIRECTORY_STATUSES, row.status, 'workspace directory status'),
    memberIds: v.parse(memberIdsSchema, parseJsonValue(memberIdsJson)),
    participations: v.parse(participationsSchema, parseJsonValue(memberParticipationJson)),
  }
}

export async function findWorkspaceById(
  db: ManagementDb,
  workspaceId: string,
): Promise<WorkspaceDirectoryRow | undefined> {
  const row = await queries.getWorkspaceById.run(db, { workspaceId })
  return row === null ? undefined : parseDirectoryRow(row)
}

export async function findWorkspaceByCreateRequestId(
  db: ManagementDb,
  requestId: string,
): Promise<WorkspaceDirectoryRow | undefined> {
  const row = await queries.getWorkspaceByCreateRequestId.run(db, { requestId })
  return row === null ? undefined : parseDirectoryRow(row)
}

export async function insertWorkspaceDirectory(
  db: ManagementDb,
  params: {
    workspaceId: string
    objectName: string
    name: string
    createRequestId: string
    createPayloadJson: string
    createdAt: number
  },
): Promise<void> {
  await queries.insertWorkspace.run(db, {
    ...params,
    updatedAt: params.createdAt,
  })
}

export async function listWorkspaceDirectory(
  db: ManagementDb,
  filter: { status?: WorkspaceStatus; query?: string; memberAgentId?: string },
): Promise<WorkspaceDirectoryRow[]> {
  const rows = await queries.listWorkspaces.run(db, {
    status: filter.status ?? null,
    query: filter.query ?? null,
    memberAgentId: filter.memberAgentId ?? null,
  })
  return rows.map(parseDirectoryRow)
}

export async function listWorkspaceDirectoryPage(
  db: ManagementDb,
  cursor: { updatedAt: number; workspaceId: string } | undefined,
  limit: number,
): Promise<WorkspaceDirectoryRow[]> {
  const rows = await queries.listWorkspacesPage.run(db, {
    cursorUpdatedAt: cursor?.updatedAt ?? null,
    cursorWorkspaceId: cursor?.workspaceId ?? null,
    limit,
  })
  return rows.map(parseDirectoryRow)
}

export interface WorkspaceDirectoryProjection {
  workspaceId: string
  name: string
  instructions: string
  status: WorkspaceStatus
  revision: number
  memberIds: string[]
  participations: Record<string, 'proactive' | 'normal' | 'quiet' | 'mentioned'>
  lastMessageSeq: number
  readPosition: number
  activeTurnCount: number
  createRequestId: string
  createPayloadJson: string
  createdAt: number
  updatedAt: number
}

export async function projectWorkspaceDirectory(
  db: ManagementDb,
  state: WorkspaceDirectoryProjection,
): Promise<void> {
  await queries.upsertWorkspaceProjection.run(db, {
    workspaceId: state.workspaceId,
    objectName: workspaceObjectName(state.workspaceId),
    name: state.name,
    instructions: state.instructions,
    status: state.status,
    memberIdsJson: JSON.stringify(state.memberIds),
    memberParticipationJson: JSON.stringify(state.participations),
    projectionRevision: state.revision,
    lastMessageSeq: state.lastMessageSeq,
    readPosition: state.readPosition,
    activeTurnCount: state.activeTurnCount,
    createRequestId: state.createRequestId,
    createPayloadJson: state.createPayloadJson,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
  })
}
