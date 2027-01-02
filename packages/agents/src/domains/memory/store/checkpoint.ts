import { prepareQuery } from '../../../shared/reylo.ts'
import type { MemoryDb } from './db.ts'
import { queries } from './queries/index.ts'

export type ExtractionSourceKind = 'agent' | 'workspace'

export async function extractionCheckpoint(db: MemoryDb, agentId: string): Promise<number> {
  return sourceExtractionCheckpoint(db, 'agent', agentId)
}

export async function sourceExtractionCheckpoint(
  db: MemoryDb,
  sourceKind: ExtractionSourceKind,
  sourceId: string,
): Promise<number> {
  const row =
    sourceKind === 'workspace'
      ? await queries.getWorkspaceExtractionCheckpoint.run(db, { workspaceId: sourceId })
      : await queries.getExtractionCheckpoint.run(db, { agentId: sourceId })
  return row?.lastEntryId ?? 0
}

export async function findExtractionCheckpointRow(
  db: MemoryDb,
  agentId: string,
  sourceKind: ExtractionSourceKind = 'agent',
) {
  if (sourceKind === 'workspace') {
    const row =
      (await queries.getWorkspaceExtractionCheckpointRow.run(db, { workspaceId: agentId })) ??
      undefined
    return row === undefined ? undefined : { ...row, sourceKind, sourceId: agentId }
  }
  const row = (await queries.getExtractionCheckpointRow.run(db, { agentId })) ?? undefined
  return row === undefined ? undefined : { ...row, sourceKind, sourceId: agentId }
}

export function insertExtractionCheckpointStatement(
  db: MemoryDb,
  agentId: string,
  lastEntryId: number,
  updatedAt: number,
  sourceKind: ExtractionSourceKind = 'agent',
): D1PreparedStatement {
  return sourceKind === 'workspace'
    ? prepareQuery(db, queries.insertWorkspaceExtractionCheckpoint, {
        workspaceId: agentId,
        lastEntryId,
        updatedAt,
      })
    : prepareQuery(db, queries.insertExtractionCheckpoint, {
        agentId,
        lastEntryId,
        updatedAt,
      })
}

export function updateExtractionCheckpointStatement(
  db: MemoryDb,
  params: {
    agentId: string
    lastEntryId: number
    nextRevision: number
    revision: number
    updatedAt: number
    sourceKind?: ExtractionSourceKind
  },
): D1PreparedStatement {
  return (params.sourceKind ?? 'agent') === 'workspace'
    ? prepareQuery(db, queries.updateWorkspaceExtractionCheckpoint, {
        workspaceId: params.agentId,
        lastEntryId: params.lastEntryId,
        nextRevision: params.nextRevision,
        revision: params.revision,
        updatedAt: params.updatedAt,
      })
    : prepareQuery(db, queries.updateExtractionCheckpoint, {
        agentId: params.agentId,
        lastEntryId: params.lastEntryId,
        nextRevision: params.nextRevision,
        revision: params.revision,
        updatedAt: params.updatedAt,
      })
}
