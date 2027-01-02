import type { MemoryDb } from './store/db.ts'
import { parseMemoryRecord, workspaceScope } from './store/db.ts'
import { queries } from './store/queries/index.ts'

export async function listWorkspaceRoomRecords(db: MemoryDb, workspaceId: string, limit: number) {
  const rows = await queries.listWorkspaceRoomRecords.run(db, {
    scope: workspaceScope(workspaceId),
    limit,
  })
  return rows.map(parseMemoryRecord)
}
