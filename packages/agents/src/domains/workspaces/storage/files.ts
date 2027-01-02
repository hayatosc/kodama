import { queries } from '../../object-storage/queries/index.ts'
import type { LocalDb } from '../../object-storage/db.ts'

export const WORKSPACE_FILE_STATES = ['uploading', 'ready', 'deleting', 'deleted'] as const
export type WorkspaceFileState = (typeof WORKSPACE_FILE_STATES)[number]
export const WORKSPACE_FILE_SOURCE_KINDS = ['operator', 'dm_import', 'work'] as const
export type WorkspaceFileSourceKind = (typeof WORKSPACE_FILE_SOURCE_KINDS)[number]

export interface WorkspaceFileRecord {
  fileId: string
  workspaceId: string
  requestId: string
  sourceKind: WorkspaceFileSourceKind
  payloadHash: string
  authorAgentId: string | null
  sourceWorkId: string | null
  sourceMessageId: string | null
  filename: string
  mediaType: string
  size: number
  storageKey: string
  state: WorkspaceFileState
  everReady: boolean
  createdAt: number
  updatedAt: number
  expiresAt: number
}

type WorkspaceFileRow = Omit<WorkspaceFileRecord, 'state' | 'sourceKind' | 'everReady'> & {
  state: string
  sourceKind: string
  everReady: number
}

function parseRow(row: WorkspaceFileRow): WorkspaceFileRecord {
  const state = WORKSPACE_FILE_STATES.find((value) => value === row.state)
  if (state === undefined) throw new TypeError(`Invalid workspace file state: ${row.state}`)
  const sourceKind = WORKSPACE_FILE_SOURCE_KINDS.find((value) => value === row.sourceKind)
  if (sourceKind === undefined)
    throw new TypeError(`Invalid workspace file source: ${row.sourceKind}`)
  return { ...row, state, sourceKind, everReady: row.everReady === 1 }
}

export function getWorkspaceFile(
  db: LocalDb,
  workspaceId: string,
  fileId: string,
): WorkspaceFileRecord | undefined {
  const row = queries.getWorkspaceFile.runSync(db.sql, { workspaceId, fileId })
  return row === null ? undefined : parseRow(row)
}

export function getWorkspaceFileByRequest(
  db: LocalDb,
  workspaceId: string,
  sourceKind: WorkspaceFileRecord['sourceKind'],
  requestId: string,
): WorkspaceFileRecord | undefined {
  const row = queries.getWorkspaceFileByRequest.runSync(db.sql, {
    workspaceId,
    sourceKind,
    requestId,
  })
  return row === null ? undefined : parseRow(row)
}

export function insertWorkspaceFile(db: LocalDb, record: WorkspaceFileRecord): void {
  queries.insertWorkspaceFile.runSync(db.sql, {
    ...record,
    everReady: record.everReady ? 1 : 0,
  })
}

export function listWorkspaceFiles(
  db: LocalDb,
  workspaceId: string,
  now: number,
  limit: number,
  before?: { createdAt: number; fileId: string },
): WorkspaceFileRecord[] {
  return queries.listWorkspaceFiles
    .runSync(db.sql, {
      workspaceId,
      now,
      limit,
      beforeCreatedAt: before?.createdAt ?? Number.MAX_SAFE_INTEGER,
      beforeFileId: before?.fileId ?? '',
    })
    .map(parseRow)
}

export function setWorkspaceFileState(
  db: LocalDb,
  workspaceId: string,
  fileId: string,
  state: WorkspaceFileState,
  updatedAt: number,
): void {
  queries.updateWorkspaceFileState.runSync(db.sql, { workspaceId, fileId, state, updatedAt })
}

export function deleteWorkspaceFile(
  db: LocalDb,
  workspaceId: string,
  fileId: string,
  updatedAt: number,
): void {
  queries.deleteWorkspaceFile.runSync(db.sql, { workspaceId, fileId, updatedAt })
}

export function purgeWorkspaceFile(db: LocalDb, workspaceId: string, fileId: string): void {
  queries.purgeWorkspaceFile.runSync(db.sql, { workspaceId, fileId })
}

export function listWorkspaceFileCleanup(
  db: LocalDb,
  now: number,
  uploadBefore: number,
): WorkspaceFileRecord[] {
  return queries.listWorkspaceFileCleanup.runSync(db.sql, { now, uploadBefore }).map(parseRow)
}

export function workspaceFileCleanupBounds(db: LocalDb): {
  readyAt: number | null
  deletedAt: number | null
  uploadingAt: number | null
  deletingCount: number
} {
  return (
    queries.getWorkspaceFileCleanupBounds.runSync(db.sql) ?? {
      readyAt: null,
      uploadingAt: null,
      deletingCount: 0,
    }
  )
}

export function markWorkspaceFileReady(
  db: LocalDb,
  workspaceId: string,
  fileId: string,
  updatedAt: number,
): boolean {
  queries.markWorkspaceFileReady.runSync(db.sql, { workspaceId, fileId, updatedAt })
  const row = getWorkspaceFile(db, workspaceId, fileId)
  return row?.state === 'ready' && row.updatedAt === updatedAt
}

export function listWorkspaceFilesByWork(
  db: LocalDb,
  workspaceId: string,
  sourceWorkId: string,
  now: number,
  limit = 100,
): WorkspaceFileRecord[] {
  return queries.listWorkspaceFilesByWork
    .runSync(db.sql, { workspaceId, sourceWorkId, now, limit })
    .map(parseRow)
}

export function claimWorkspaceFileState(
  db: LocalDb,
  workspaceId: string,
  fileId: string,
  expectedState: WorkspaceFileState,
  nextState: WorkspaceFileState,
  now: number,
): boolean {
  queries.claimWorkspaceFileState.runSync(db.sql, {
    workspaceId,
    fileId,
    expectedState,
    nextState,
    now,
  })
  const row = getWorkspaceFile(db, workspaceId, fileId)
  return row?.state === nextState && row.updatedAt === now
}
