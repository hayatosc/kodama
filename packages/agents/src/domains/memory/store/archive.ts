import type { MemoryDb } from './db.ts'
import { queries } from './queries/index.ts'

interface ArchiveSegment {
  id: string
  agentId: string
  firstEntry: number
  lastEntry: number
  entryCount: number
  r2Prefix: string
  sha256: string
  bytes: number
  firstAt: number
  lastAt: number
  createdAt: number
}

async function archivedSegment(
  db: MemoryDb,
  segmentId: string,
): Promise<ArchiveSegment | undefined> {
  const row = await queries.getArchiveSegmentById.run(db, { id: segmentId })
  return row ?? undefined
}

export async function nextArchivedSegment(
  db: MemoryDb,
  agentId: string,
  after: number,
): Promise<ArchiveSegment | undefined> {
  const row = await queries.getNextArchiveSegment.run(db, { agentId, after })
  return row ?? undefined
}

export function historySegments(
  db: MemoryDb,
  agentId: string,
  limit: number,
  cursor: { lastAt: number; lastEntry: number } | undefined,
): Promise<ArchiveSegment[]> {
  return queries.listHistorySegments.run(db, {
    agentId,
    limit,
    cursorLastAt: cursor?.lastAt ?? null,
    cursorLastEntry: cursor?.lastEntry ?? null,
  })
}

export async function catalogSegment(db: MemoryDb, row: ArchiveSegment): Promise<void> {
  if ((await archivedSegment(db, row.id)) !== undefined) return
  await queries.insertArchiveSegment.run(db, row)
  if ((await archivedSegment(db, row.id)) === undefined) {
    throw new Error(`Archive catalog row ${row.id} was not stored`)
  }
}
