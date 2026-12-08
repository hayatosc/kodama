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
  changedScopes,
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

/** What the daily consolidation needs from the memory agent. */
export interface DailyConsolidationDeps {
  db: MemoryDb
  cleanupRequiredOverrides: (runId: string, now: number) => Promise<void>
  /** Remove settled jobs older than the time given. */
  forgetSettledJobs: (before: number) => Promise<number>
  enqueue: (job: MemoryJob) => Promise<unknown>
  /** The last scope the previous run consolidated, if any. */
  readCursor: () => Promise<Scope | undefined>
  writeCursor: (scope: Scope) => Promise<void>
  now: number
}

/**
 * Run maintenance, then queue one consolidation per scope changed in the last day.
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
  const scopes = await changedScopes(db, now - DAY_MS, await deps.readCursor())
  for (const scope of scopes) {
    await deps.enqueue({ kind: 'consolidate', scope, day: consolidationDay(now) })
  }
  const last = scopes.at(-1)
  if (last !== undefined) await deps.writeCursor(last)
  await recordSizes(db, runId, now)
  return { scopes: scopes.length }
}
