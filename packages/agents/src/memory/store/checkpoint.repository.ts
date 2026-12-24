import { prepareQuery } from '../../lib/reylo.ts'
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
  const row = await queries.getExtractionCheckpoint.run(db, { sourceKind, sourceId })
  return row?.lastEntryId ?? 0
}

export async function findExtractionCheckpointRow(
  db: MemoryDb,
  agentId: string,
  sourceKind: ExtractionSourceKind = 'agent',
) {
  return (
    (await queries.getExtractionCheckpointRow.run(db, {
      sourceKind,
      sourceId: agentId,
    })) ?? undefined
  )
}

export function insertExtractionCheckpointStatement(
  db: MemoryDb,
  agentId: string,
  lastEntryId: number,
  updatedAt: number,
  sourceKind: ExtractionSourceKind = 'agent',
): D1PreparedStatement {
  return prepareQuery(db, queries.insertExtractionCheckpoint, {
    sourceKind,
    sourceId: agentId,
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
  return prepareQuery(db, queries.updateExtractionCheckpoint, {
    sourceKind: params.sourceKind ?? 'agent',
    sourceId: params.agentId,
    lastEntryId: params.lastEntryId,
    nextRevision: params.nextRevision,
    revision: params.revision,
    updatedAt: params.updatedAt,
  })
}
