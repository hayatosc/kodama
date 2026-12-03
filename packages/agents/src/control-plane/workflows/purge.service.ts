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
 * 4. `object`: its last usage is ingested, then the object's storage and alarm are removed and the
 *    registry row becomes a `deleted` tombstone.
 *
 * Shared-space records, shared credentials, daily usage totals, and the audit log stay.
 *
 * @see docs/agents.md — Lifecycle
 *
 * @module
 */
import { safeFailure } from '../../lib/errors.ts'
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
  purgeManagementStatements,
  purgeStepStatement,
  releasePurgeLease,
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

/**
 * Advance the purge of `row` from `expected` to `next`, with the step's audit row and any
 * `statements` of the step itself in the same batch.
 */
async function advance(
  call: PurgeCall,
  row: AgentRow,
  expected: PurgeState,
  next: PurgeState,
  statements: readonly D1PreparedStatement[] = [],
): Promise<void> {
  await runBatch(call.db, [
    ...statements,
    purgeStepStatement(call.db, {
      agentId: row.agentId,
      expected,
      next,
      releaseSlug: expected === 'management',
    }),
    stepAudit(call, row, expected),
  ])
}

/** What one purge step did: finished its step, used up this run's bounds, or could not proceed. */
type StepOutcome = 'advanced' | 'more' | 'held'

async function purgeManagement(call: PurgeCall, row: AgentRow): Promise<StepOutcome> {
  await advance(call, row, 'management', 'memory', purgeManagementStatements(call.db, row.agentId))
  return 'advanced'
}

async function purgeMemory(call: PurgeCall, row: AgentRow): Promise<StepOutcome> {
  const jobs = await call.env.AGENTS.getByName(MEMORY_AGENT_NAME).declineMemoryJobsOf(row.agentId)
  // A running job's writes could land after the rows are removed; the next run tries again.
  if (jobs.running) return 'held'
  const db = memoryDb(call.env.MEMORY_DB)
  for (let round = 0; round < MEMORY_ROUNDS; round++) {
    if ((await purgeAgentMemoryBatch(db, row.agentId, MEMORY_BATCH)) > 0) continue
    await advance(call, row, 'memory', 'archive')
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
async function purgeArchive(call: PurgeCall, row: AgentRow): Promise<StepOutcome> {
  let drained = true
  for (const prefix of agentR2Prefixes(row.agentId)) {
    if (!(await drainPrefix(call, prefix))) drained = false
  }
  if (!drained) return 'more'
  await advance(call, row, 'archive', 'object')
  return 'advanced'
}

async function purgeObject(call: PurgeCall, row: AgentRow): Promise<StepOutcome> {
  // Usage the object recorded but the daily totals have not ingested would be lost with it.
  const usage = await drainUsage(call, row, USAGE_PAGES)
  if (usage !== 'drained') return usage
  await call.env.AGENTS.getByName(row.objectName).purgeStorage()
  await runBatch(call.db, [
    ...purgedStatements(call.db, { agentId: row.agentId, updatedAt: call.now }),
    stepAudit(call, row, 'object'),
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

const STEPS: Record<
  Exclude<PurgeState, 'done'>,
  (call: PurgeCall, row: AgentRow) => Promise<StepOutcome>
> = {
  management: purgeManagement,
  memory: purgeMemory,
  archive: purgeArchive,
  object: purgeObject,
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
 * {@link purgeAgent}, also telling whether the run stopped because its step could not proceed or
 * another run holds the purge (`held`), rather than because it finished or used up this run's
 * bounds. Every entry holds the agent's purge lease while it runs, so the cron and a manual check
 * never ingest the same usage page or remove the same data at once.
 */
export async function continuePurge(
  call: PurgeCall,
  agentId: string,
): Promise<{ row: AgentRow; held: boolean }> {
  const leaseId = crypto.randomUUID()
  // Leases follow the wall clock: a run's `now` may be set ahead to pass the grace period.
  const now = Date.now()
  if (!(await claimPurgeLease(call.db, { agentId, leaseId, now, until: now + PURGE_LEASE_MS }))) {
    const row = await agentRow(call.db, agentId)
    return { row, held: row.status === 'deleting' }
  }
  try {
    return await purgeSteps(call, agentId)
  } finally {
    await releasePurgeLease(call.db, agentId, leaseId)
  }
}

async function purgeSteps(
  call: PurgeCall,
  agentId: string,
): Promise<{ row: AgentRow; held: boolean }> {
  while (true) {
    const row = await agentRow(call.db, agentId)
    if (row.status !== 'deleting' || row.purgeAfter === null || row.purgeAfter > call.now) {
      return { row, held: false }
    }
    const state = row.purgeState ?? 'management'
    if (state === 'done') return { row, held: false }
    if (state !== 'object' && !(await isObjectStopped(call.db, agentId))) {
      await stopDeleting(call, row)
      if (!(await isObjectStopped(call.db, agentId))) return { row, held: true }
    }
    const outcome = await STEPS[state](call, row)
    if (outcome !== 'advanced') return { row, held: outcome === 'held' }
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
