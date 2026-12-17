import { prepareQuery, runBatch, runChanges } from '../../lib/reylo.ts'
import { SEARCH_VERSION } from '../../lib/search-text.ts'
import { parseMemoryRecord, parseScope } from './db.ts'
import type { MemoryDb, MemoryRecord, Scope } from './db.ts'
import { queries } from './queries/index.ts'
import { termStatements } from './statements.repository.ts'

export const CONSOLIDATION_RECORD_LIMIT = 200
export const SCOPES_PER_DAY = 200
const RESEGMENT_ROWS = 50
const BATCH_ROWS = 500

export async function advanceConsolidationCutoff(db: MemoryDb, before: number): Promise<void> {
  await queries.insertConsolidationCutoff.run(db, { before })
}

export async function changedScopes(
  db: MemoryDb,
  since: number,
  before: number,
  after: Scope | undefined,
  limit: number,
): Promise<Scope[]> {
  const rows = await queries.listChangedScopes.run(db, { since, before, after: after ?? '', limit })
  return rows.map((row) => parseScope(row.scope))
}

export async function consolidationRecords(db: MemoryDb, scope: Scope): Promise<MemoryRecord[]> {
  const rows = await queries.listConsolidationRecords.run(db, {
    scope,
    limit: CONSOLIDATION_RECORD_LIMIT,
  })
  return rows.map(parseMemoryRecord)
}

export async function resegmentRecords(db: MemoryDb): Promise<number> {
  const rows = await queries.listResegmentRecords.run(db, {
    searchVersion: SEARCH_VERSION,
    limit: RESEGMENT_ROWS,
  })
  await runBatch(
    db,
    rows.flatMap((row) => [
      prepareQuery(db, queries.deleteMemoryTermsByRecord, { recordId: row.id }),
      ...termStatements(db, row.id, row.content),
      prepareQuery(db, queries.updateRecordSearchVersion, {
        id: row.id,
        searchVersion: SEARCH_VERSION,
      }),
    ]),
  )
  return rows.length
}

export function forgetOldClaims(db: MemoryDb, before: number): Promise<number> {
  return runChanges(db, queries.deleteOldRevisionClaims, { before, limit: BATCH_ROWS })
}

export function forgetOldLedger(db: MemoryDb, before: number): Promise<number> {
  return runChanges(db, queries.deleteOldMemoryLedger, { before, limit: BATCH_ROWS })
}

export async function recordSizes(db: MemoryDb, runId: string, now: number): Promise<void> {
  const probe = await prepareQuery(db, queries.getMemoryLedger).run()
  const counts = await queries.listCountActiveRecordsByScope.run(db)
  await queries.insertMemoryLedger.run(db, {
    at: now,
    runId,
    opId: null,
    actor: 'consolidation',
    action: 'meta',
    target: 'record',
    targetId: '',
    detailJson: JSON.stringify({ sizeAfter: probe.meta.size_after, counts }),
  })
}

export async function listOverridesOfRequired(db: MemoryDb, after: string, limit: number) {
  return queries.listOverridesOfRequired.run(db, { after, limit })
}
