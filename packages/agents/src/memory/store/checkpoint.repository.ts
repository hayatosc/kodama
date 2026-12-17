import { prepareQuery } from '../../lib/reylo.ts'
import type { MemoryDb } from './db.ts'
import { queries } from './queries/index.ts'

export async function extractionCheckpoint(db: MemoryDb, agentId: string): Promise<number> {
  const row = await queries.getExtractionCheckpoint.run(db, { agentId })
  return row?.lastEntryId ?? 0
}

export async function findExtractionCheckpointRow(db: MemoryDb, agentId: string) {
  return (await queries.getExtractionCheckpointRow.run(db, { agentId })) ?? undefined
}

export function insertExtractionCheckpointStatement(
  db: MemoryDb,
  agentId: string,
  lastEntryId: number,
  updatedAt: number,
): D1PreparedStatement {
  return prepareQuery(db, queries.insertExtractionCheckpoint, {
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
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateExtractionCheckpoint, params)
}
