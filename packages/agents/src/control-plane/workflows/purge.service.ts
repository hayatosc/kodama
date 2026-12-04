/**
 * The purge of deleted agents, run by the daily cron once an agent's grace period has passed. It
 * resumes from the step the registry holds in `purge_state`, and every step can run again safely:
 *
 * 1. `management`: credential grants and references, MCP assignments and requests, and
 *    configuration versions, in one batch that also releases the slug;
 * 2. `memory`: the memory agent declines queued jobs about the agent, then its own memory scope,
 *    skills, task progress, extraction checkpoint, and archive segment rows are deleted in bounded
 *    batches;
 * 3. `archive`: its transcript archive and artifacts in R2, a bounded number of pages per run;
 * 4. `object`: its last usage is ingested;
 * 5. `done`: the object's storage and alarm are removed and the registry row becomes a `deleted`
 *    tombstone. From this step on, waking the object erases it.
 *
 * Shared-space records, shared credentials, daily usage totals, and the audit log stay.
 *
 * @see docs/agents.md — Lifecycle
 *
 * @module
 */
import { isConstraintError, safeFailure } from '../../lib/errors.ts'
import { runBatch } from '../../lib/reylo.ts'
import { MEMORY_AGENT_NAME } from '../../memory/jobs.ts'
import { memoryDb } from '../../memory/store/db.ts'
import { purgeAgentMemoryBatch } from '../../memory/store/purge.repository.ts'
import type { AgentEnv } from '../../env.ts'
import { auditIgnoreStatement } from '../audit.service.ts'
import type { AgentRow } from '../db.ts'
import {
  claimPurgeLease,
  isObjectStopped,
  listDuePurges,
  listUnstoppedDeletes,
  markPurgeAttempted,
  markStopAttempted,
  purgedStatements,
  purgeLeaseFence,
  purgeManagementStatements,
  purgeStepStatement,
  releasePurgeLease,
  renewPurgeLease,
} from '../purge.repository.ts'
import type { PurgeState } from '../purge.repository.ts'
import { agentRow } from '../registry.service.ts'
import type { ManagementCall } from './agents.service.ts'
import { stopDeleting } from './lifecycle.service.ts'
import { drainUsage } from './usage.service.ts'

/** What the purge reaches beyond the management flows: memory D1 and the R2 bucket. */
export type PurgeCall = ManagementCall & {
  env: ManagementCall['env'] & Pick<AgentEnv, 'MEMORY_DB' | 'ARCHIVE'>
}

/** Agents purged per cron run; the rest wait for the next run. */
const AGENTS_PER_RUN = 5
/** Deleting agents whose failed object stop is retried per cron run. */
const STOPS_PER_RUN = 20
/** Rows per memory table per batch, and batches per run. */
const MEMORY_BATCH = 500
const MEMORY_ROUNDS = 20
/** R2 list pages (of up to 1000 keys) deleted per prefix per run. */
const R2_PAGES_PER_PREFIX = 5
/** How long one run may hold a purge; longer than any run's bounds take. */
const PURGE_LEASE_MS = 15 * 60_000
/** Usage pages ingested before the object is removed. */
const USAGE_PAGES = 20

/**
 * Why a purge run could not proceed: another run holds the purge, the object has not confirmed its
 * stop, an unfinished invocation holds its usage back, or a memory job about it is still running.
 */
export type PurgeHold = 'lease' | 'stop' | 'usage' | 'memory_job'

/** How many due agents a run finished, and how many it left for a later run. */
export interface PurgeResult {
  purged: number
  pending: number
}

/** The R2 key prefixes of an agent's data: its transcript archive and its artifacts. */
export function agentR2Prefixes(agentId: string): [archive: string, artifacts: string] {
  return [`archive/${agentId}/`, `artifacts/${encodeURIComponent(agentId)}/`]
}

/** The audit row of one finished purge step. */
function stepAudit(call: PurgeCall, row: AgentRow, step: PurgeState): D1PreparedStatement {
  return auditIgnoreStatement(call.db, {
    opId: `agent.purge.${step}:${row.agentId}`,
    at: call.now,
    source: 'system',
    action: `agent.purge.${step}`,
    targetKind: 'agent',
    targetId: row.agentId,
  })
}

/** One purge run: the call and the purge lease it holds. */
interface PurgeRun {
  call: PurgeCall
  leaseId: string
}

/** The run's purge lease was taken over before one of its batches committed. */
class LeaseLost extends Error {}

/**
 * Run `statements` of the step `state` as one batch that commits only while this run still holds
 * the purge lease at that step, so a run that stalled past its lease commits none of them.
 *
 * @throws {@link LeaseLost} When another run took the lease over first.
 */
async function leasedBatch(
  { call, leaseId }: PurgeRun,
  agentId: string,
  state: PurgeState,
  statements: readonly D1PreparedStatement[],
): Promise<void> {
  const [open, close] = purgeLeaseFence(call.db, { agentId, leaseId, state })
  try {
    await runBatch(call.db, [open, ...statements, close])
  } catch (error) {
    if (!isConstraintError(error)) throw error
    const until = Date.now() + PURGE_LEASE_MS
    if (!(await renewPurgeLease(call.db, { agentId, leaseId, until }))) throw new LeaseLost()
    throw error
  }
}

/**
 * Advance the purge of `row` from `expected` to `next`, with the step's audit row and any
 * `statements` of the step itself in the same batch.
 */
async function advance(
  run: PurgeRun,
  row: AgentRow,
  expected: PurgeState,
  next: PurgeState,
  statements: readonly D1PreparedStatement[] = [],
): Promise<void> {
  await leasedBatch(run, row.agentId, expected, [
    ...statements,
    purgeStepStatement(run.call.db, {
      agentId: row.agentId,
      leaseId: run.leaseId,
      expected,
      next,
      releaseSlug: expected === 'management',
    }),
    stepAudit(run.call, row, expected),
  ])
}

/** What one purge step did: finished its step, used up this run's bounds, or could not proceed. */
type StepOutcome = 'advanced' | 'more' | PurgeHold

async function purgeManagement(run: PurgeRun, row: AgentRow): Promise<StepOutcome> {
  const statements = purgeManagementStatements(run.call.db, row.agentId)
  await advance(run, row, 'management', 'memory', statements)
  return 'advanced'
}

async function purgeMemory(run: PurgeRun, row: AgentRow): Promise<StepOutcome> {
  const memoryAgent = run.call.env.AGENTS.getByName(MEMORY_AGENT_NAME)
  const jobs = await memoryAgent.declineMemoryJobsOf(row.agentId)
  // A running job's writes could land after the rows are removed; the next run tries again.
  if (jobs.running) return 'memory_job'
  const db = memoryDb(run.call.env.MEMORY_DB)
  for (let round = 0; round < MEMORY_ROUNDS; round++) {
    if ((await purgeAgentMemoryBatch(db, row.agentId, MEMORY_BATCH)) > 0) continue
    await advance(run, row, 'memory', 'archive')
    return 'advanced'
  }
  return 'more'
}

/**
 * Delete up to `R2_PAGES_PER_PREFIX` pages of keys under `prefix`.
 *
 * @returns Whether the prefix is empty.
 */
async function drainPrefix(call: PurgeCall, prefix: string): Promise<boolean> {
  for (let page = 0; page < R2_PAGES_PER_PREFIX; page++) {
    const listed = await call.env.ARCHIVE.list({ prefix, limit: 1000 })
    if (listed.objects.length === 0) return true
    await call.env.ARCHIVE.delete(listed.objects.map((object) => object.key))
  }
  return (await call.env.ARCHIVE.list({ prefix, limit: 1 })).objects.length === 0
}

// Each prefix has its own budget, so a long transcript archive does not hold back the artifacts.
async function purgeArchive(run: PurgeRun, row: AgentRow): Promise<StepOutcome> {
  let drained = true
  for (const prefix of agentR2Prefixes(row.agentId)) {
    if (!(await drainPrefix(run.call, prefix))) drained = false
  }
  if (!drained) return 'more'
  await advance(run, row, 'archive', 'object')
  return 'advanced'
}

async function purgeObject(run: PurgeRun, row: AgentRow): Promise<StepOutcome> {
  // Usage the object recorded but the daily totals have not ingested would be lost with it.
  const usage = await drainUsage(run.call, row, USAGE_PAGES)
  if (usage === 'held') return 'usage'
  if (usage === 'more') return 'more'
  await advance(run, row, 'object', 'done')
  return 'advanced'
}

/** The refusal of a call that woke the object of an agent whose purge reached `done`. */
function isPurgedRefusal(error: unknown): boolean {
  return error instanceof Error && /^agent_unavailable: .* is purged$/.test(error.message)
}

async function removeObject(run: PurgeRun, row: AgentRow): Promise<StepOutcome> {
  const { call, leaseId } = run
  try {
    await call.env.AGENTS.getByName(row.objectName).purgeStorage()
  } catch (error) {
    // An object woken by this call erased its storage before refusing it.
    if (!isPurgedRefusal(error)) throw error
  }
  await leasedBatch(run, row.agentId, 'done', [
    ...purgedStatements(call.db, { agentId: row.agentId, leaseId, updatedAt: call.now }),
    auditIgnoreStatement(call.db, {
      opId: `agent.purge:${row.agentId}`,
      at: call.now,
      source: 'system',
      action: 'agent.purge',
      targetKind: 'agent',
      targetId: row.agentId,
    }),
  ])
  return 'advanced'
}

const STEPS: Record<PurgeState, (run: PurgeRun, row: AgentRow) => Promise<StepOutcome>> = {
  management: purgeManagement,
  memory: purgeMemory,
  archive: purgeArchive,
  object: purgeObject,
  done: removeObject,
}

/**
 * Run the purge of one deleting agent from the step the registry holds, as far as this run's
 * bounds allow. An agent that is not deleting, or whose grace period has not passed, is left as
 * it is. Nothing is removed before the object confirmed it stopped: the stop is tried first, and
 * its failure leaves every step for a later run.
 *
 * @returns The registry row after the run; `deleted` once the purge finished.
 * @throws When the object could not be stopped.
 */
export async function purgeAgent(call: PurgeCall, agentId: string): Promise<AgentRow> {
  return (await continuePurge(call, agentId)).row
}

/**
 * {@link purgeAgent}, also telling why the run stopped when its step could not proceed or another
 * run holds the purge (`held`), rather than because it finished or used up this run's bounds.
 * Every entry holds the agent's purge lease while it runs, so the cron and a manual check never
 * ingest the same usage page or remove the same data at once, and renews it before each step: a
 * run that stalled past its lease finds it taken over and stops, and every step it still commits
 * changes nothing.
 */
export async function continuePurge(
  call: PurgeCall,
  agentId: string,
): Promise<{ row: AgentRow; held: PurgeHold | null }> {
  const leaseId = crypto.randomUUID()
  // Leases follow the wall clock: a run's `now` may be set ahead to pass the grace period.
  const now = Date.now()
  if (!(await claimPurgeLease(call.db, { agentId, leaseId, now, until: now + PURGE_LEASE_MS }))) {
    const row = await agentRow(call.db, agentId)
    return { row, held: row.status === 'deleting' ? 'lease' : null }
  }
  try {
    return await purgeSteps({ call, leaseId }, agentId)
  } finally {
    await releasePurgeLease(call.db, agentId, leaseId)
  }
}

async function purgeSteps(
  run: PurgeRun,
  agentId: string,
): Promise<{ row: AgentRow; held: PurgeHold | null }> {
  const { call, leaseId } = run
  while (true) {
    const row = await agentRow(call.db, agentId)
    if (row.status !== 'deleting' || row.purgeAfter === null || row.purgeAfter > call.now) {
      return { row, held: null }
    }
    const until = Date.now() + PURGE_LEASE_MS
    if (!(await renewPurgeLease(call.db, { agentId, leaseId, until }))) {
      return { row, held: 'lease' }
    }
    const state = row.purgeState ?? 'management'
    if (state !== 'object' && state !== 'done' && !(await isObjectStopped(call.db, agentId))) {
      await stopDeleting(call, row)
      if (!(await isObjectStopped(call.db, agentId))) return { row, held: 'stop' }
    }
    let outcome: StepOutcome
    try {
      outcome = await STEPS[state](run, row)
    } catch (error) {
      if (!(error instanceof LeaseLost)) throw error
      // The run that took over may have finished the purge since.
      const now = await agentRow(call.db, agentId)
      return { row: now, held: now.status === 'deleting' ? 'lease' : null }
    }
    if (outcome === 'advanced') continue
    return { row, held: outcome === 'more' ? null : outcome }
  }
}

/**
 * Retry the stops of deleting agents whose object did not confirm one, then purge the deleting
 * agents whose grace period has passed, a few per run. One agent's failure is logged and leaves
 * its stop or step for the next run, behind the agents not tried as recently.
 */
export async function purgeAgents(call: PurgeCall): Promise<PurgeResult> {
  for (const row of await listUnstoppedDeletes(call.db, STOPS_PER_RUN)) {
    await markStopAttempted(call.db, row.agentId, call.now)
    try {
      await stopDeleting(call, row)
    } catch (error) {
      console.error(`Stopping deleting agent ${row.agentId} failed`, safeFailure(error))
    }
  }
  const rows = await listDuePurges(call.db, call.now, AGENTS_PER_RUN)
  let purged = 0
  for (const row of rows) {
    await markPurgeAttempted(call.db, row.agentId, call.now)
    try {
      if ((await purgeAgent(call, row.agentId)).status === 'deleted') purged++
    } catch (error) {
      console.error(`Purging agent ${row.agentId} failed`, safeFailure(error))
    }
  }
  return { purged, pending: rows.length - purged }
}
