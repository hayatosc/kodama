/**
 * Data-access repository for removing one agent's own memory from memory D1 when the agent is
 * purged. Shared-space records stay.
 *
 * @see docs/agents.md — Lifecycle
 *
 * @module
 */
import { prepareQuery } from '../../lib/reylo.ts'
import { agentScope } from './db.ts'
import type { MemoryDb } from './db.ts'
import { queries } from './queries/index.ts'

/**
 * Delete up to `limit` rows of each of the agent's memory tables in one batch: the search terms,
 * ledger rows, and revision claims of its records, then records left with none of them, the
 * ledger rows and revision claims of its skills, tasks, and checkpoint, its skills, task progress,
 * archive segment rows, extraction checkpoint, and scope revision.
 *
 * @returns How many rows the batch removed; call again until it removes none.
 */
export async function purgeAgentMemoryBatch(
  db: MemoryDb,
  agentId: string,
  limit: number,
): Promise<number> {
  const scope = agentScope(agentId)
  const pattern = `${agentId}/%`
  const results = await db.batch([
    prepareQuery(db, queries.deletePurgeRecordClaims, { scope, limit }),
    prepareQuery(db, queries.deletePurgeMemoryLedgerRecords, { scope, limit }),
    prepareQuery(db, queries.deletePurgeMemoryTerms, { scope, limit }),
    // Only records whose terms, ledger rows, and claims are gone, so no cascade exceeds the limit.
    prepareQuery(db, queries.deletePurgeMemoryRecords, { scope, limit }),
    prepareQuery(db, queries.deletePurgeMemoryLedgerKeys, { pattern, limit }),
    prepareQuery(db, queries.deletePurgeAgentClaims, { agentId, pattern, limit }),
    prepareQuery(db, queries.deletePurgeArchiveSegments, { agentId, limit }),
    prepareQuery(db, queries.deletePurgeSkills, { agentId, limit }),
    prepareQuery(db, queries.deletePurgeTaskProgress, { agentId, limit }),
    prepareQuery(db, queries.deletePurgeExtractionCheckpoint, { agentId }),
    prepareQuery(db, queries.deletePurgeScopeRevision, { scope }),
  ])
  return results.reduce((sum, result) => sum + (result.meta.changes ?? 0), 0)
}

/** Agent IDs that own memory D1 data (records of `agent:` scopes, skills, tasks, checkpoints, archive segments) after `cursor`. */
export async function listMemoryAgentIds(
  db: MemoryDb,
  page: { cursor: string; limit: number },
): Promise<string[]> {
  return (await queries.listMemoryAgentIds.run(db, page)).map((row) => row.agentId)
}
