/**
 * Data-access repository for memory term search and usage counter updates in memory D1.
 *
 * @module
 */
import { prepareQuery, runBatch } from '../../lib/reylo.ts'
import { agentScope, parseMemoryRecord } from './db.ts'
import type { MemoryDb, MemoryRecord, Scope } from './db.ts'
import { newScopeRevision } from './statements.repository.ts'
import { queries } from './queries/index.ts'

/** Active record IDs matching every search term either exactly or by prefix range. */
export async function listMatchingRecordIds(
  db: MemoryDb,
  terms: readonly string[],
  prefix: boolean,
  scopes: readonly Scope[],
  forAgent: string | undefined,
  limit: number,
): Promise<string[]> {
  const own = forAgent === undefined ? null : agentScope(forAgent)
  const params = {
    own,
    scopesJson: JSON.stringify(scopes),
    termsJson: JSON.stringify(terms),
    limit,
  }
  const rows = prefix
    ? await queries.listRecordsWithTermPrefix.run(db, params)
    : await queries.listRecordsWithTermExact.run(db, params)
  return rows.map((row) => row.id)
}

/** Hydrate memory records for a chunk of matched IDs. */
export async function listMemoryRecordsByIds(
  db: MemoryDb,
  ids: readonly string[],
): Promise<MemoryRecord[]> {
  if (ids.length === 0) return []
  const rows = await queries.listMemoryRecordsByIds.run(db, { idsJson: JSON.stringify(ids) })
  return rows.map(parseMemoryRecord)
}

/** Increment `useCount` and update `lastUsedAt` for returned search results in one batch. */
export async function incrementMemoryRecordUses(
  db: MemoryDb,
  records: readonly MemoryRecord[],
  now: number,
): Promise<void> {
  if (records.length === 0) return
  const idsJson = JSON.stringify(records.map(({ id }) => id))
  await runBatch(db, [
    prepareQuery(db, queries.insertUsedPromptScopeRevisions, {
      idsJson,
      revision: newScopeRevision(),
      usedAt: now,
    }),
    prepareQuery(db, queries.updateIncrementMemoryRecordUse, { idsJson, lastUsedAt: now }),
  ])
}
