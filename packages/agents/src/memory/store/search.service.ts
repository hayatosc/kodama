import { partialTermSet, searchTermSets } from '../../lib/search-text.ts'
import type { MemoryDb, MemoryRecord, Scope } from './db.ts'
import { incrementMemoryRecordUses, listMatchingRecords } from './search.repository.ts'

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
  const best = async (records: { record: MemoryRecord; matched: number }[]) => {
    const ranked = records
      .map(({ record, matched }) => ({ record, matched, score: score(record, now) }))
      .sort(
        (a, b) =>
          b.matched - a.matched ||
          b.score - a.score ||
          b.record.updatedAt - a.record.updatedAt ||
          a.record.id.localeCompare(b.record.id),
      )
      .slice(0, limit)
      .map(({ record }) => record)
    if (countUse) await incrementMemoryRecordUses(db, ranked, now)
    return ranked
  }
  const matching = (terms: readonly string[], prefix: boolean, atLeast?: number) =>
    listMatchingRecords(db, terms, prefix, scopes, forAgent, MAX_MATCHES, sourceKind, atLeast)
  for (const { terms, prefix } of searchTermSets(query)) {
    const records = await matching(terms, prefix)
    if (records.length > 0) return best(records)
  }
  const { terms } = partialTermSet(query)
  if (terms.length < 2) return []
  const partial = await matching(terms, false, 1)
  const most = partial[0]?.matched ?? 0
  return best(partial.filter(({ matched }) => matched >= most / 2))
}
