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
  listDuePurges,
  purgedStatements,
  purgeManagementStatements,
  purgeStepStatement,
} from '../purge.repository.ts'
import type { PurgeState } from '../purge.repository.ts'
import { agentRow } from '../registry.service.ts'
import type { ManagementCall } from './agents.service.ts'
import { drainUsage } from './usage.service.ts'

/** What the purge reaches beyond the management flows: memory D1 and the R2 bucket. */
export type PurgeCall = ManagementCall & {
  env: ManagementCall['env'] & Pick<AgentEnv, 'MEMORY_DB' | 'ARCHIVE'>
}

/** Agents purged per cron run; the rest wait for the next run. */
const AGENTS_PER_RUN = 5
/** Rows per memory table per batch, and batches per run. */
const MEMORY_BATCH = 500
const MEMORY_ROUNDS = 20
/** R2 list pages (of up to 1000 keys) deleted per run. */
const R2_PAGES = 10
/** Usage pages ingested before the object is removed. */
const USAGE_PAGES = 20

/** How many due agents a run finished, and how many it left for a later run. */
export interface PurgeResult {
  purged: number
  pending: number
}

/** The R2 key prefixes of an agent's data: its transcript archive and its artifacts. */
export function agentR2Prefixes(agentId: string): string[] {
  return [`archive/${agentId}/`, `artifacts/${encodeURIComponent(agentId)}/`]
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
    auditIgnoreStatement(call.db, {
      opId: `agent.purge.${expected}:${row.agentId}`,
      at: call.now,
      source: 'system',
      action: `agent.purge.${expected}`,
      targetKind: 'agent',
      targetId: row.agentId,
    }),
  ])
}

async function purgeManagement(call: PurgeCall, row: AgentRow): Promise<boolean> {
  await advance(call, row, 'management', 'memory', purgeManagementStatements(call.db, row.agentId))
  return true
}

async function purgeMemory(call: PurgeCall, row: AgentRow): Promise<boolean> {
  await call.env.AGENTS.getByName(MEMORY_AGENT_NAME).declineMemoryJobsOf(row.agentId)
  const db = memoryDb(call.env.MEMORY_DB)
  for (let round = 0; round < MEMORY_ROUNDS; round++) {
    if ((await purgeAgentMemoryBatch(db, row.agentId, MEMORY_BATCH)) > 0) continue
    await advance(call, row, 'memory', 'archive')
    return true
  }
  return false
}

async function purgeArchive(call: PurgeCall, row: AgentRow): Promise<boolean> {
  let pages = 0
  for (const prefix of agentR2Prefixes(row.agentId)) {
    while (true) {
      if (pages >= R2_PAGES) return false
      const listed = await call.env.ARCHIVE.list({ prefix, limit: 1000 })
      if (listed.objects.length === 0) break
      await call.env.ARCHIVE.delete(listed.objects.map((object) => object.key))
      pages++
    }
  }
  await advance(call, row, 'archive', 'object')
  return true
}

async function purgeObject(call: PurgeCall, row: AgentRow): Promise<boolean> {
  // Usage the object recorded but the daily totals have not ingested would be lost with it.
  if (!(await drainUsage(call, row, USAGE_PAGES))) return false
  await call.env.AGENTS.getByName(row.objectName).purgeStorage()
  await runBatch(call.db, [
    ...purgedStatements(call.db, { agentId: row.agentId, updatedAt: call.now }),
    auditIgnoreStatement(call.db, {
      opId: `agent.purge:${row.agentId}`,
      at: call.now,
      source: 'system',
      action: 'agent.purge',
      targetKind: 'agent',
      targetId: row.agentId,
    }),
  ])
  return true
}

const STEPS: Record<
  Exclude<PurgeState, 'done'>,
  (call: PurgeCall, row: AgentRow) => Promise<boolean>
> = {
  management: purgeManagement,
  memory: purgeMemory,
  archive: purgeArchive,
  object: purgeObject,
}

/**
 * Run the purge of one deleting agent from the step the registry holds, as far as this run's
 * bounds allow. An agent that is not deleting, or whose grace period has not passed, is left as
 * it is.
 *
 * @returns The registry row after the run; `deleted` once the purge finished.
 */
export async function purgeAgent(call: PurgeCall, agentId: string): Promise<AgentRow> {
  while (true) {
    const row = await agentRow(call.db, agentId)
    if (row.status !== 'deleting' || row.purgeAfter === null || row.purgeAfter > call.now) {
      return row
    }
    const state = row.purgeState ?? 'management'
    if (state === 'done') return row
    if (!(await STEPS[state](call, row))) return row
  }
}

/**
 * Purge the deleting agents whose grace period has passed, a few per run. One agent's failure is
 * logged and leaves its step for the next run.
 */
export async function purgeAgents(call: PurgeCall): Promise<PurgeResult> {
  const rows = await listDuePurges(call.db, call.now, AGENTS_PER_RUN)
  let purged = 0
  for (const row of rows) {
    try {
      if ((await purgeAgent(call, row.agentId)).status === 'deleted') purged++
    } catch (error) {
      console.error(`Purging agent ${row.agentId} failed`, safeFailure(error))
    }
  }
  return { purged, pending: rows.length - purged }
}
