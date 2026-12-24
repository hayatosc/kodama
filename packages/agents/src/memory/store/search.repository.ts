import { prepareQuery, runBatch } from '../../lib/reylo.ts'
import { agentScope, parseMemoryRecord } from './db.ts'
import type { MemoryDb, MemoryRecord, Scope } from './db.ts'
import { newScopeRevision } from './statements.repository.ts'
import { queries } from './queries/index.ts'

export async function listMatchingRecords(
  db: MemoryDb,
  terms: readonly string[],
  prefix: boolean,
  scopes: readonly Scope[],
  forAgent: string | undefined,
  limit: number,
  sourceKind?: string,
  sourceId?: string,
): Promise<MemoryRecord[]> {
  const own = forAgent === undefined ? null : agentScope(forAgent)
  const params = {
    own,
    scopesJson: JSON.stringify(scopes),
    termsJson: JSON.stringify(terms),
    sourceKind: sourceKind ?? '',
    sourceId: sourceId ?? '',
    limit,
  }
  const rows = prefix
    ? await queries.listRecordsWithTermPrefix.run(db, params)
    : await queries.listRecordsWithTermExact.run(db, params)
  return rows.map(parseMemoryRecord)
}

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
