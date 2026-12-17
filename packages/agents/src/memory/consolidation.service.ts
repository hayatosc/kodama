import type { MemoryJob } from './jobs.ts'
import type { MemoryDb, Scope } from './store/db.ts'
import {
  advanceConsolidationCutoff,
  changedScopes,
  SCOPES_PER_DAY,
  forgetOldClaims,
  forgetOldLedger,
  recordSizes,
  resegmentRecords,
} from './store/maintenance.service.ts'
import { curateSkills } from './store/skills.service.ts'
import { curateTasks } from './store/tasks.service.ts'

const DAY_MS = 24 * 60 * 60 * 1000
export const LEDGER_RETENTION_MS = 90 * DAY_MS
const SETTLED_JOB_RETENTION_MS = 30 * DAY_MS
const RETENTION_BATCHES_PER_DAY = 20

export function consolidationDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

export interface ConsolidationCursor {
  since: number
  pending?: { before: number; after: Scope }
}

interface DailyConsolidationDeps {
  db: MemoryDb
  cleanupRequiredOverrides: (runId: string, now: number) => Promise<void>
  forgetSettledJobs: (before: number) => Promise<number>
  enqueue: (job: MemoryJob) => Promise<unknown>
  readCursor: () => Promise<ConsolidationCursor | Scope | undefined>
  writeCursor: (cursor: ConsolidationCursor) => Promise<void>
  now: number
}

export async function consolidateDaily(deps: DailyConsolidationDeps): Promise<{ scopes: number }> {
  const { db, now } = deps
  const runId = `consolidate:${consolidationDay(now)}`
  for (let batch = 0; batch < RETENTION_BATCHES_PER_DAY; batch += 1) {
    if ((await deps.forgetSettledJobs(now - SETTLED_JOB_RETENTION_MS)) === 0) break
  }
  for (let batch = 0; batch < RETENTION_BATCHES_PER_DAY; batch += 1) {
    if ((await forgetOldLedger(db, now - LEDGER_RETENTION_MS)) === 0) break
  }
  for (let batch = 0; batch < RETENTION_BATCHES_PER_DAY; batch += 1) {
    if ((await forgetOldClaims(db, now - LEDGER_RETENTION_MS)) === 0) break
  }
  await resegmentRecords(db)
  await deps.cleanupRequiredOverrides(runId, now)
  await curateSkills(db, runId, now)
  await curateTasks(db, runId, now)
  const scopes = await enqueueChangedScopes(deps)
  await recordSizes(db, runId, now)
  return { scopes }
}

async function enqueueChangedScopes(deps: DailyConsolidationDeps): Promise<number> {
  const { db, now } = deps
  const stored = await deps.readCursor()
  let cursor: ConsolidationCursor =
    typeof stored === 'string' ? { since: 0 } : (stored ?? { since: now - DAY_MS })
  if (stored === undefined) await deps.writeCursor(cursor)
  await advanceConsolidationCutoff(db, Math.max(now, cursor.pending?.before ?? cursor.since))
  const scopes = new Set<Scope>()
  while (cursor.since < now) {
    const before = cursor.pending?.before ?? now
    const limit = SCOPES_PER_DAY - scopes.size
    const page = await changedScopes(db, cursor.since, before, cursor.pending?.after, limit)
    for (const scope of page) scopes.add(scope)
    const last = page.at(-1)
    if (last !== undefined && page.length === limit) {
      cursor = { since: cursor.since, pending: { before, after: last } }
      break
    }
    cursor = { since: before }
  }
  for (const scope of scopes) {
    await deps.enqueue({ kind: 'consolidate', scope, day: consolidationDay(now) })
  }
  await deps.writeCursor(cursor)
  return scopes.size
}
