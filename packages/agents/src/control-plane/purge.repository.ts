/**
 * Data-access repository for deleting agents from management D1: the move to `deleting`, the purge
 * steps, and the tombstone.
 *
 * @see docs/agents.md — Lifecycle
 *
 * @module
 */
import { prepareQuery } from '../lib/reylo.ts'
import type { AgentStatus } from '../protocol.ts'
import { parseAgentRow } from './db.ts'
import type { AgentRow, ManagementDb, PURGE_STATES } from './db.ts'
import { queries } from './queries/index.ts'

/** A step of the purge, in order; `done` follows the last. */
export type PurgeState = (typeof PURGE_STATES)[number]

/**
 * Prepare the move of a working agent from `expected` as of row version `expectedAt` to `deleting`,
 * starting its purge at the management step once `purgeAfter` has passed.
 */
export function deleteAgentStatement(
  db: ManagementDb,
  params: {
    agentId: string
    expected: AgentStatus
    expectedAt: number
    purgeAfter: number
    updatedAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateAgentDelete, params)
}

/**
 * Deleting agents whose object has not confirmed it stopped, before the purge reaches it, the least
 * recently tried first.
 */
export async function listUnstoppedDeletes(db: ManagementDb, limit: number): Promise<AgentRow[]> {
  const rows = await queries.listAgentsUnstopped.run(db, { limit })
  return rows.map(parseAgentRow)
}

/**
 * Take the purge of a deleting agent for one run until `until`, unless another run holds it.
 *
 * @returns Whether this run holds it.
 */
export async function claimPurgeLease(
  db: ManagementDb,
  params: { agentId: string; leaseId: string; now: number; until: number },
): Promise<boolean> {
  return (await queries.updatePurgeLeaseClaim.run(db, params)) !== null
}

/**
 * Extend a purge lease this run still holds, so the next step runs with the full lease ahead.
 *
 * @returns Whether this run still holds it; another run took it over once it lapsed.
 */
export async function renewPurgeLease(
  db: ManagementDb,
  params: { agentId: string; leaseId: string; until: number },
): Promise<boolean> {
  return (await queries.updatePurgeLeaseRenew.run(db, params)) !== null
}

/** Give up a purge lease this run holds. */
export async function releasePurgeLease(db: ManagementDb, agentId: string, leaseId: string) {
  await queries.updatePurgeLeaseRelease.run(db, { agentId, leaseId })
}

/** Whether a deleting agent's object confirmed it holds `deleting` and its run was stopped. */
export async function isObjectStopped(db: ManagementDb, agentId: string): Promise<boolean> {
  return (
    ((await queries.getAgentObjectStopped.run(db, { agentId }))?.objectStoppedAt ?? null) !== null
  )
}

/** Record that a deleting agent's object holds `deleting` and its run was stopped. */
export async function markObjectStopped(db: ManagementDb, agentId: string, at: number) {
  await queries.updateObjectStopped.run(db, { agentId, at })
}

/** Record a stop retry, which moves the agent behind the other unstopped agents. */
export async function markStopAttempted(db: ManagementDb, agentId: string, at: number) {
  await queries.updateStopAttempted.run(db, { agentId, at })
}

/** Record a purge attempt, which moves the agent behind the other due agents. */
export async function markPurgeAttempted(db: ManagementDb, agentId: string, at: number) {
  await queries.updatePurgeAttempted.run(db, { agentId, at })
}

/**
 * Deleting agents whose grace period has passed and whose object confirmed it stopped, the least
 * recently tried first.
 */
export async function listDuePurges(
  db: ManagementDb,
  now: number,
  limit: number,
): Promise<AgentRow[]> {
  const rows = await queries.listAgentsDuePurge.run(db, { now, limit })
  return rows.map(parseAgentRow)
}

/**
 * Prepare the removal of everything management D1 holds for one agent except its registry row and
 * its usage and audit history: grants, credential references, MCP assignments and requests, and
 * configuration versions.
 */
export function purgeManagementStatements(
  db: ManagementDb,
  agentId: string,
): D1PreparedStatement[] {
  return [
    prepareQuery(db, queries.deletePurgeCredentialGrants, { agentId }),
    prepareQuery(db, queries.deletePurgeCredentialRefs, { agentId }),
    prepareQuery(db, queries.deletePurgeMcpAssignments, { agentId }),
    prepareQuery(db, queries.deletePurgeMcpIntents, { agentId }),
    prepareQuery(db, queries.deletePurgeMcpProposals, { agentId }),
    prepareQuery(db, queries.deletePurgeMcpRequests, { agentId }),
    prepareQuery(db, queries.deletePurgeConfigVersions, { agentId }),
  ]
}

/**
 * Prepare the advance of a deleting agent's purge from `expected` to `next` by the run holding
 * `leaseId`; it changes nothing when another run advanced it first or took the lease over.
 * `releaseSlug` frees the slug for reuse.
 */
export function purgeStepStatement(
  db: ManagementDb,
  params: {
    agentId: string
    leaseId: string
    expected: PurgeState
    next: PurgeState
    releaseSlug: boolean
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.updatePurgeStep, {
    agentId: params.agentId,
    leaseId: params.leaseId,
    expected: params.expected,
    next: params.next,
    releaseSlug: params.releaseSlug ? 1 : 0,
  })
}

/**
 * Prepare the final move of a purged agent to `deleted` by the run holding `leaseId`, leaving its
 * row as a tombstone.
 */
export function purgedStatements(
  db: ManagementDb,
  params: { agentId: string; leaseId: string; updatedAt: number },
): D1PreparedStatement[] {
  return [
    prepareQuery(db, queries.updateAgentPurged, params),
    prepareQuery(db, queries.deletePurgeUsageIngestion, { agentId: params.agentId }),
  ]
}

/**
 * Statements to put first and last in a batch of the purge run holding `leaseId` at step `state`:
 * the first fails the whole batch with a constraint error when, at commit time, another run has
 * taken the lease over or the purge has left that step.
 */
export function purgeLeaseFence(
  db: ManagementDb,
  params: { agentId: string; leaseId: string; state: PurgeState },
): readonly [open: D1PreparedStatement, close: D1PreparedStatement] {
  const operationId = crypto.randomUUID()
  return [
    prepareQuery(db, queries.insertPurgeLeaseFence, { operationId, ...params }),
    prepareQuery(db, queries.deleteAgentWriteFence, { operationId }),
  ] as const
}
