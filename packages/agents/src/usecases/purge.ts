import { isConstraintError, safeFailure } from '../shared/errors.ts'
import { deleteWork, listWorkIdsByAssigneePage } from '../domains/registry/work-db.ts'
import { workObjectName } from '../domains/workspaces/work/object-name.ts'
import { runBatch } from '../shared/reylo.ts'
import { MEMORY_AGENT_NAME } from '../domains/memory/jobs.ts'
import { memoryDb } from '../domains/memory/store/db.ts'
import { purgeAgentMemoryBatch } from '../domains/memory/store/purge.ts'
import type { AgentEnv } from '../env.ts'
import { auditIgnoreStatement } from '../domains/registry/audit.ts'
import type { AgentRow } from '../domains/registry/db.ts'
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
} from '../domains/registry/purge.ts'
import type { PurgeState } from '../domains/registry/purge.ts'
import { agentRow } from '../domains/registry/registry.ts'
import type { ManagementCall } from '../domains/registry/agents.ts'
import { stopDeleting } from '../domains/registry/lifecycle.ts'
import { drainUsage } from './usage-sync.ts'

export type PurgeCall = ManagementCall & {
  env: ManagementCall['env'] & Pick<AgentEnv, 'MEMORY_DB' | 'ARCHIVE'>
}

const AGENTS_PER_RUN = 5
const STOPS_PER_RUN = 20
const MEMORY_BATCH = 500
const MEMORY_ROUNDS = 20
const R2_PAGES_PER_PREFIX = 5
const PURGE_LEASE_MS = 15 * 60_000
const USAGE_PAGES = 20

export type PurgeHold = 'lease' | 'stop' | 'usage' | 'memory_job'

interface PurgeResult {
  purged: number
  pending: number
}

export function agentR2Prefixes(agentId: string): [archive: string, artifacts: string] {
  return [`archive/${agentId}/`, `artifacts/${encodeURIComponent(agentId)}/`]
}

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

interface PurgeRun {
  call: PurgeCall
  leaseId: string
}

class LeaseLost extends Error {}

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

type StepOutcome = 'advanced' | 'more' | PurgeHold

async function purgeManagement(run: PurgeRun, row: AgentRow): Promise<StepOutcome> {
  const statements = purgeManagementStatements(run.call.db, row.agentId)
  await advance(run, row, 'management', 'memory', statements)
  return 'advanced'
}

async function purgeMemory(run: PurgeRun, row: AgentRow): Promise<StepOutcome> {
  const memoryAgent = run.call.env.AGENTS.getByName(MEMORY_AGENT_NAME)
  const jobs = await memoryAgent.declineMemoryJobsOf(row.agentId)
  if (jobs.running) return 'memory_job'
  const db = memoryDb(run.call.env.MEMORY_DB)
  for (let round = 0; round < MEMORY_ROUNDS; round++) {
    if ((await purgeAgentMemoryBatch(db, row.agentId, MEMORY_BATCH)) > 0) continue
    await advance(run, row, 'memory', 'archive')
    return 'advanced'
  }
  return 'more'
}

async function drainPrefix(call: PurgeCall, prefix: string): Promise<boolean> {
  for (let page = 0; page < R2_PAGES_PER_PREFIX; page++) {
    const listed = await call.env.ARCHIVE.list({ prefix, limit: 1000 })
    if (listed.objects.length === 0) return true
    await call.env.ARCHIVE.delete(listed.objects.map((object) => object.key))
  }
  return (await call.env.ARCHIVE.list({ prefix, limit: 1 })).objects.length === 0
}

async function purgeArchive(run: PurgeRun, row: AgentRow): Promise<StepOutcome> {
  const workIds = await listWorkIdsByAssigneePage(run.call.db, row.agentId, '', 20)
  for (const workId of workIds) {
    const object = run.call.env.AGENTS.getByName(workObjectName(row.agentId, workId))
    const alreadyWiped = await object.fenceWork()
    if (!alreadyWiped) {
      const usage = await drainUsage(
        run.call,
        { agentId: `work:${workId}`, objectName: workObjectName(row.agentId, workId) },
        USAGE_PAGES,
      )
      if (usage === 'held') return 'usage'
      if (usage === 'more') return 'more'
      await object.purgeWorkStorage()
    }
    await deleteWork(run.call.db, workId)
  }
  if (workIds.length === 20) return 'more'
  const agentUsage = await drainUsage(run.call, row, USAGE_PAGES)
  if (agentUsage === 'held') return 'usage'
  if (agentUsage === 'more') return 'more'
  let drained = true
  for (const prefix of agentR2Prefixes(row.agentId)) {
    if (!(await drainPrefix(run.call, prefix))) drained = false
  }
  if (!drained) return 'more'
  await advance(run, row, 'archive', 'object')
  return 'advanced'
}

async function purgeObject(run: PurgeRun, row: AgentRow): Promise<StepOutcome> {
  const usage = await drainUsage(run.call, row, USAGE_PAGES)
  if (usage === 'held') return 'usage'
  if (usage === 'more') return 'more'
  await advance(run, row, 'object', 'done')
  return 'advanced'
}

function isPurgedRefusal(error: unknown): boolean {
  return error instanceof Error && /^agent_unavailable: .* is purged$/.test(error.message)
}

async function removeObject(run: PurgeRun, row: AgentRow): Promise<StepOutcome> {
  const { call, leaseId } = run
  try {
    await call.env.AGENTS.getByName(row.objectName).purgeStorage()
  } catch (error) {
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

export async function purgeAgent(call: PurgeCall, agentId: string): Promise<AgentRow> {
  return (await continuePurge(call, agentId)).row
}

export async function continuePurge(
  call: PurgeCall,
  agentId: string,
): Promise<{ row: AgentRow; held: PurgeHold | null }> {
  const leaseId = crypto.randomUUID()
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
      const now = await agentRow(call.db, agentId)
      return { row: now, held: now.status === 'deleting' ? 'lease' : null }
    }
    if (outcome === 'advanced') continue
    return { row, held: outcome === 'more' ? null : outcome }
  }
}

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
