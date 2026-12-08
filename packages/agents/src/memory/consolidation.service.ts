/**
 * Daily consolidation service: bounded retention and maintenance, then model jobs for changed scopes.
 *
 * @see docs/memory.md — Consolidate
 *
 * @module
 */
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
/** How long ledger rows and revision claims are kept. */
export const LEDGER_RETENTION_MS = 90 * DAY_MS
/** How long settled jobs are kept in the memory agent's queue. */
export const SETTLED_JOB_RETENTION_MS = 30 * DAY_MS
/** Bound daily retention work per table; any remaining expired rows wait for the next run. */
const RETENTION_BATCHES_PER_DAY = 20

/** The UTC day of `now`, the key of one consolidation per scope. */
export function consolidationDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

/** Earliest unscanned time, plus the window and scope key of an unfinished page scan. */
export interface ConsolidationCursor {
  since: number
  pending?: { before: number; after: Scope }
}

/** What the daily consolidation needs from the memory agent. */
export interface DailyConsolidationDeps {
  db: MemoryDb
  cleanupRequiredOverrides: (runId: string, now: number) => Promise<void>
  /** Remove settled jobs older than the time given. */
  forgetSettledJobs: (before: number) => Promise<number>
  enqueue: (job: MemoryJob) => Promise<unknown>
  /** Older installations stored just a scope, without a timestamp. */
  readCursor: () => Promise<ConsolidationCursor | Scope | undefined>
  writeCursor: (cursor: ConsolidationCursor) => Promise<void>
  now: number
}

/**
 * Run maintenance, then resume any backlog before discovering newer changed scopes.
 *
 * @returns How many scopes got a job, at most 200.
 */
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
  // A legacy scope key has no time bound. Replay existing records once, in bounded pages.
  let cursor: ConsolidationCursor =
    typeof stored === 'string' ? { since: 0 } : (stored ?? { since: now - DAY_MS })
  // A failed first enqueue must not reset the starting time to tomorrow's moving window.
  if (stored === undefined) await deps.writeCursor(cursor)
  await advanceConsolidationCutoff(db, Math.max(now, cursor.pending?.before ?? cursor.since))
  const scopes = new Set<Scope>()
  // At most the unfinished window and its successor, with one shared daily budget.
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
