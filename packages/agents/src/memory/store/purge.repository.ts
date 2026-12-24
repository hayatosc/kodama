import { prepareQuery } from '../../lib/reylo.ts'
import { agentScope } from './db.ts'
import type { MemoryDb } from './db.ts'
import { queries } from './queries/index.ts'

export async function purgeAgentMemoryBatch(
  db: MemoryDb,
  agentId: string,
  limit: number,
): Promise<number> {
  const scope = agentScope(agentId)
  const pattern = `${agentId}/%`
  const results = await db.batch([
    prepareQuery(db, queries.deletePurgeRevisionClaims, { scope, agentId, pattern, limit }),
    prepareQuery(db, queries.deletePurgeMemoryLedger, { scope, pattern, limit }),
    prepareQuery(db, queries.deletePurgeMemoryTerms, { scope, limit }),
    prepareQuery(db, queries.deletePurgeMemoryRecords, { scope, limit }),
    prepareQuery(db, queries.deletePurgeArchiveSegments, { agentId, limit }),
    prepareQuery(db, queries.deletePurgeSkills, { agentId, limit }),
    prepareQuery(db, queries.deletePurgeTaskProgress, { agentId, limit }),
    prepareQuery(db, queries.deletePurgeExtractionCheckpoint, {
      sourceKind: 'agent',
      sourceId: agentId,
    }),
    prepareQuery(db, queries.deletePurgeScopeRevision, { scope }),
  ])
  return results.reduce((sum, result) => sum + (result.meta.changes ?? 0), 0)
}

export async function listMemoryAgentIds(
  db: MemoryDb,
  page: { cursor: string; limit: number },
): Promise<string[]> {
  return (await queries.listMemoryAgentIds.run(db, page)).map((row) => row.agentId)
}
