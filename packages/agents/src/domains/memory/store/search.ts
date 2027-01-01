import { searchTermSets } from '../../../shared/search-text.ts'
import type { MemoryDb, MemoryRecord, Scope } from './db.ts'
import { prepareQuery, runBatch } from '../../../shared/reylo.ts'
import { agentScope, parseMemoryRecord } from './db.ts'
import { newScopeRevision } from './statements.ts'
import { queries } from './queries/index.ts'

export interface SearchOptions {
  query: string
  scopes: readonly Scope[]
  now: number
  limit?: number
  countUse?: boolean
  forAgent?: string
  sourceKind?: string
}

const EVENT_HALF_LIFE_MS = 30 * 24 * 60 * 60 * 1000

function score(record: MemoryRecord, now: number): number {
  const age = Math.max(0, now - record.observedAt)
  const recency = record.kind === 'event' ? 0.5 ** (age / EVENT_HALF_LIFE_MS) : 1
  return (0.5 + record.importance) * recency * (1 + Math.log1p(record.useCount) / 10)
}

const MAX_MATCHES = 500
export async function searchMemory(
  db: MemoryDb,
  { query, scopes, now, limit = 10, countUse = true, forAgent, sourceKind }: SearchOptions,
): Promise<MemoryRecord[]> {
  if (scopes.length === 0) return []
  for (const { terms, prefix } of searchTermSets(query)) {
    const records = await listMatchingRecords(
      db,
      terms,
      prefix,
      scopes,
      forAgent,
      MAX_MATCHES,
      sourceKind,
    )
    if (records.length === 0) continue
    const ranked = records
      .map((record) => ({ record, score: score(record, now) }))
      .sort(
        (a, b) =>
          b.score - a.score ||
          b.record.updatedAt - a.record.updatedAt ||
          a.record.id.localeCompare(b.record.id),
      )
      .slice(0, limit)
      .map(({ record }) => record)
    if (countUse) await incrementMemoryRecordUses(db, ranked, now)
    return ranked
  }
  return []
}

export async function listMatchingRecords(
  db: MemoryDb,
  terms: readonly string[],
  prefix: boolean,
  scopes: readonly Scope[],
  forAgent: string | undefined,
  limit: number,
  sourceKind?: string,
): Promise<MemoryRecord[]> {
  const own = forAgent === undefined ? null : agentScope(forAgent)
  const params = {
    own,
    scopesJson: JSON.stringify(scopes),
    termsJson: JSON.stringify(terms),
    sourceKind: sourceKind ?? '',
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
