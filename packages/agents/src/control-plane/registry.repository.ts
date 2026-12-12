/**
 * Data-access repository for the agent registry and MCP assignment commit fences in management D1.
 *
 * @see docs/agents.md — Registry and admission
 *
 * @module
 */
import { prepareQuery } from '../lib/reylo.ts'
import type { AgentStatus } from '../protocol.ts'
import { parseAgentRow } from './db.ts'
import type { AgentRow, ManagementDb } from './db.ts'
import { queries } from './queries/index.ts'

/** Parameters required to insert a new agent row. */
export interface InsertAgentParams {
  agentId: string
  objectName: string
  kind: AgentRow['kind']
  displayName: string
  slug: string | null
  status: AgentStatus
  currentVersion: number
  createdAt: number
  updatedAt: number
}

/** Parameters required to record an MCP assignment commit fence. */
export interface McpFenceAssignmentParams {
  operationId: string
  agentId: string
  toolId: string
  serverId: string
  serverRevision: number
  digest: string
  credentialId: string
  createdAt: number
}

/** Fetch one agent registry row by ID, or `undefined` when absent. */
export async function findAgentById(
  db: ManagementDb,
  agentId: string,
): Promise<AgentRow | undefined> {
  const row = await queries.getAgentById.run(db, { agentId })
  return row === null ? undefined : parseAgentRow(row)
}

/** Fetch one agent registry row by Durable Object name, or `undefined` when absent. */
export async function findAgentByObjectName(
  db: ManagementDb,
  objectName: string,
): Promise<AgentRow | undefined> {
  const row = await queries.getAgentByObjectName.run(db, { objectName })
  return row === null ? undefined : parseAgentRow(row)
}

/** Fetch one agent registry row by slug, or `undefined` when absent. */
export async function findAgentBySlug(
  db: ManagementDb,
  slug: string,
): Promise<AgentRow | undefined> {
  const row = await queries.getAgentBySlug.run(db, { slug })
  return row === null ? undefined : parseAgentRow(row)
}

/** List agents whose UUID starts with `prefixPattern`, bounded by `limit`. */
export async function listAgentsByPrefix(
  db: ManagementDb,
  prefixPattern: string,
  limit: number,
): Promise<AgentRow[]> {
  const rows = await queries.listAgentsByPrefix.run(db, { prefixPattern, limit })
  return rows.map(parseAgentRow)
}

/** List active working agent projection rows for discovery, bounded after `cursor`. */
export async function listDiscoverAgentRows(db: ManagementDb, cursor: string | null) {
  return queries.listDiscoverAgents.run(db, { cursor })
}

/** List registry rows filtered optionally by kind and status. */
export async function listRegistryAgents(
  db: ManagementDb,
  filter: { kind?: AgentRow['kind']; status?: AgentStatus },
): Promise<AgentRow[]> {
  const rows = await queries.listAgents.run(db, {
    kind: filter.kind ?? null,
    status: filter.status ?? null,
  })
  return rows.map(parseAgentRow)
}

/** List usage sources ordered after `cursor`, leaving out deleted and object-purged agents. */
export async function listAgentsAfterCursor(db: ManagementDb, cursor: string, limit: number) {
  return queries.listAgentsAfterCursor.run(db, { cursor, limit })
}

/** List wrapped-around usage sources up to `cursor`, leaving out deleted and object-purged agents. */
export async function listAgentsWrap(db: ManagementDb, cursor: string, limit: number) {
  return queries.listAgentsWrap.run(db, { cursor, limit })
}

/** List agents needing reconciliation ordered after `cursor`. */
export async function listAgentsForReconcile(
  db: ManagementDb,
  cursor: string,
  limit: number,
): Promise<AgentRow[]> {
  const rows = await queries.listAgentsForReconcile.run(db, { cursor, limit })
  return rows.map(parseAgentRow)
}

/** List wrapped-around agents needing reconciliation up to `cursor`. */
export async function listAgentsForReconcileWrap(
  db: ManagementDb,
  cursor: string,
  limit: number,
): Promise<AgentRow[]> {
  const rows = await queries.listAgentsForReconcileWrap.run(db, { cursor, limit })
  return rows.map(parseAgentRow)
}

/** Prepare an insert statement for a new agent row. */
export function insertAgentStatement(
  db: ManagementDb,
  params: InsertAgentParams,
): D1PreparedStatement {
  return prepareQuery(db, queries.insertAgent, params)
}

/**
 * Prepare a statement moving a provisioning agent, as of `expectedAt`, to `status`; it changes
 * nothing when the row was written since.
 */
export function activateAgentStatement(
  db: ManagementDb,
  params: { status: AgentStatus; updatedAt: number; expectedAt: number; agentId: string },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateActivateAgent, params)
}

/**
 * Prepare a statement moving a working agent from `expected` as of `expectedAt` to `status`; it
 * changes nothing when the row moved since, even back to `expected`. The move clears the state the
 * object confirmed, so reconciliation finds the object behind until it confirms the new state.
 */
export function updateStatusStatement(
  db: ManagementDb,
  params: {
    agentId: string
    expected: AgentStatus
    expectedAt: number
    status: AgentStatus
    updatedAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateAgentStatus, params)
}

/**
 * Prepare the audit row of a lifecycle move, written only while the agent still holds `expected` as
 * of `expectedAt`. It goes right before {@link updateStatusStatement} with the same condition in
 * the same batch, so it records only the move that lands, even when a losing move chose the same
 * time as the winner.
 */
export function lifecycleAuditStatement(
  db: ManagementDb,
  params: {
    opId: string
    at: number
    source: 'operator' | 'system'
    action: string
    agentId: string
    expected: AgentStatus
    expectedAt: number
    detailJson: string
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertLifecycleAudit, params)
}

/**
 * Record that the agent's object took `status` from the registry row of version `updatedAt`; it
 * changes nothing when the row moved on since, so a late confirmation never covers a newer state.
 */
export async function confirmObjectStatus(
  db: ManagementDb,
  agentId: string,
  held: { status: AgentStatus; updatedAt: number },
): Promise<void> {
  await queries.updateConfirmObjectStatus.run(db, { agentId, ...held })
}

/** Prepare a statement updating an agent's display name and/or slug. */
export function renameAgentStatement(
  db: ManagementDb,
  params: {
    displayName: string | null
    updateSlug: number
    slug: string | null
    updatedAt: number
    agentId: string
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateRenameAgent, params)
}

/** Prepare a statement advancing an agent's desired configuration version. */
export function advanceDesiredVersionStatement(
  db: ManagementDb,
  params: { version: number; updatedAt: number; agentId: string; expected: number },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateAdvanceDesiredVersion, params)
}

/** Record that the agent's object applied `version`; never moves backwards or past desired. */
export async function reportAppliedVersion(
  db: ManagementDb,
  agentId: string,
  version: number,
): Promise<void> {
  await queries.updateReportAppliedVersion.run(db, {
    version,
    agentId,
    appliedCeiling: version,
    desiredFloor: version,
  })
}

/** Prepare a statement committing an MCP tool assignment fence inside a config write batch. */
export function commitMcpFenceAgentAssignmentStatement(
  db: ManagementDb,
  params: McpFenceAssignmentParams,
): D1PreparedStatement {
  return prepareQuery(db, queries.insertCommitMcpFenceAgentAssignment, params)
}

/** Abort the entire write if its new provider or its chat-originated creator is unavailable. */
export function providerWriteFence(db: ManagementDb, provider: string, creator?: string) {
  const operationId = crypto.randomUUID()
  return [
    prepareQuery(db, queries.insertProviderWriteFence, {
      operationId,
      provider,
      creator: creator ?? null,
    }),
    prepareQuery(db, queries.deleteAgentWriteFence, { operationId }),
  ]
}

/**
 * Statements to put first and last in a batch that writes for a working agent: the first fails
 * the whole batch with a constraint error when the agent is deleting or deleted at commit time.
 */
export function agentWriteFence(
  db: ManagementDb,
  agentId: string,
): readonly [open: D1PreparedStatement, close: D1PreparedStatement] {
  const operationId = crypto.randomUUID()
  return [
    prepareQuery(db, queries.insertAgentWriteFence, { operationId, agentId }),
    prepareQuery(db, queries.deleteAgentWriteFence, { operationId }),
  ] as const
}
