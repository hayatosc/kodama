import { prepareQuery } from '../../shared/reylo.ts'
import type { AgentStatus } from '../../protocol.ts'
import { parseAgentRow } from './db.ts'
import type { AgentRow, ManagementDb, PURGE_STATES } from './db.ts'
import { queries } from './queries/index.ts'

export type PurgeState = (typeof PURGE_STATES)[number]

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

export async function listUnstoppedDeletes(db: ManagementDb, limit: number): Promise<AgentRow[]> {
  const rows = await queries.listAgentsUnstopped.run(db, { limit })
  return rows.map(parseAgentRow)
}

export async function claimPurgeLease(
  db: ManagementDb,
  params: { agentId: string; leaseId: string; now: number; until: number },
): Promise<boolean> {
  return (await queries.updatePurgeLeaseClaim.run(db, params)) !== null
}

export async function renewPurgeLease(
  db: ManagementDb,
  params: { agentId: string; leaseId: string; until: number },
): Promise<boolean> {
  return (await queries.updatePurgeLeaseRenew.run(db, params)) !== null
}

export async function releasePurgeLease(db: ManagementDb, agentId: string, leaseId: string) {
  await queries.updatePurgeLeaseRelease.run(db, { agentId, leaseId })
}

export async function isObjectStopped(db: ManagementDb, agentId: string): Promise<boolean> {
  return (
    ((await queries.getAgentObjectStopped.run(db, { agentId }))?.objectStoppedAt ?? null) !== null
  )
}

export async function markObjectStopped(db: ManagementDb, agentId: string, at: number) {
  await queries.updateObjectStopped.run(db, { agentId, at })
}

export async function markStopAttempted(db: ManagementDb, agentId: string, at: number) {
  await queries.updateStopAttempted.run(db, { agentId, at })
}

export async function markPurgeAttempted(db: ManagementDb, agentId: string, at: number) {
  await queries.updatePurgeAttempted.run(db, { agentId, at })
}

export async function listDuePurges(
  db: ManagementDb,
  now: number,
  limit: number,
): Promise<AgentRow[]> {
  const rows = await queries.listAgentsDuePurge.run(db, { now, limit })
  return rows.map(parseAgentRow)
}

export function purgeManagementStatements(
  db: ManagementDb,
  agentId: string,
): D1PreparedStatement[] {
  return [
    prepareQuery(db, queries.deletePurgeCredentialGrants, { agentId }),
    prepareQuery(db, queries.deletePurgeMcpAssignments, { agentId }),
    prepareQuery(db, queries.deletePurgeMcpIntents, { agentId }),
    prepareQuery(db, queries.deletePurgeMcpProposals, { agentId }),
    prepareQuery(db, queries.deletePurgeMcpRequests, { agentId }),
    prepareQuery(db, queries.deletePurgeConfigVersions, { agentId }),
    prepareQuery(db, queries.deletePurgeHandoffs, { agentId }),
  ]
}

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

export function purgedStatements(
  db: ManagementDb,
  params: { agentId: string; leaseId: string; updatedAt: number },
): D1PreparedStatement[] {
  return [
    prepareQuery(db, queries.updateAgentPurged, params),
    prepareQuery(db, queries.deletePurgeUsageIngestion, { agentId: params.agentId }),
  ]
}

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
