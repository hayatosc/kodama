import { prepareQuery } from '../../shared/reylo.ts'
import type { AgentStatus } from '../../protocol.ts'
import { parseAgentRow } from './db.ts'
import type { AgentRow, ManagementDb } from './db.ts'
import { queries } from './queries/index.ts'

export interface InsertAgentParams {
  agentId: string
  objectName: string
  kind: AgentRow['kind']
  displayName: string
  slug: string | null
  avatarJson?: string
  status: AgentStatus
  currentVersion: number
  createdAt: number
  updatedAt: number
}

interface McpFenceAssignmentParams {
  operationId: string
  agentId: string
  toolId: string
  serverId: string
  serverRevision: number
  digest: string
  credentialId: string
  createdAt: number
}

export async function findAgentById(
  db: ManagementDb,
  agentId: string,
): Promise<AgentRow | undefined> {
  const row = await queries.getAgentById.run(db, { agentId })
  return row === null ? undefined : parseAgentRow(row)
}

export async function findAgentByObjectName(
  db: ManagementDb,
  objectName: string,
): Promise<AgentRow | undefined> {
  const row = await queries.getAgentByObjectName.run(db, { objectName })
  return row === null ? undefined : parseAgentRow(row)
}

export async function findAgentBySlug(
  db: ManagementDb,
  slug: string,
): Promise<AgentRow | undefined> {
  const row = await queries.getAgentBySlug.run(db, { slug })
  return row === null ? undefined : parseAgentRow(row)
}

export async function listAgentsByPrefix(
  db: ManagementDb,
  prefixPattern: string,
  limit: number,
): Promise<AgentRow[]> {
  const rows = await queries.listAgentsByPrefix.run(db, { prefixPattern, limit })
  return rows.map(parseAgentRow)
}

export async function listDiscoverAgentRows(db: ManagementDb, cursor: string | null) {
  return queries.listDiscoverAgents.run(db, { cursor })
}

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

export async function listAgentsAfterCursor(db: ManagementDb, cursor: string, limit: number) {
  return queries.listAgentsAfterCursor.run(db, { cursor, limit })
}

export async function listAgentsWrap(db: ManagementDb, cursor: string, limit: number) {
  return queries.listAgentsWrap.run(db, { cursor, limit })
}

export async function listAgentsForReconcile(
  db: ManagementDb,
  cursor: string,
  limit: number,
): Promise<AgentRow[]> {
  const rows = await queries.listAgentsForReconcile.run(db, { cursor, limit })
  return rows.map(parseAgentRow)
}

export async function listAgentsForReconcileWrap(
  db: ManagementDb,
  cursor: string,
  limit: number,
): Promise<AgentRow[]> {
  const rows = await queries.listAgentsForReconcileWrap.run(db, { cursor, limit })
  return rows.map(parseAgentRow)
}

export function insertAgentStatement(
  db: ManagementDb,
  params: InsertAgentParams,
): D1PreparedStatement {
  return prepareQuery(db, queries.insertAgent, { avatarJson: null, ...params })
}

export function activateAgentStatement(
  db: ManagementDb,
  params: { status: AgentStatus; updatedAt: number; expectedAt: number; agentId: string },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateActivateAgent, params)
}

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

export async function confirmObjectStatus(
  db: ManagementDb,
  agentId: string,
  held: { status: AgentStatus; updatedAt: number },
): Promise<void> {
  await queries.updateConfirmObjectStatus.run(db, { agentId, ...held })
}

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

export function updateAvatarStatement(
  db: ManagementDb,
  params: { agentId: string; avatarJson: string | null; updatedAt: number },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateAgentAvatar, params)
}

export function advanceDesiredVersionStatement(
  db: ManagementDb,
  params: { version: number; updatedAt: number; agentId: string; expected: number },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateAdvanceDesiredVersion, params)
}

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

export function commitMcpFenceAgentAssignmentStatement(
  db: ManagementDb,
  params: McpFenceAssignmentParams,
): D1PreparedStatement {
  return prepareQuery(db, queries.insertCommitMcpFenceAgentAssignment, params)
}

export async function requireProviderCredential(db: ManagementDb, provider: string) {
  const row = await queries.getProviderStatus.run(db, { provider })
  if (row?.status !== 'active')
    throw new TypeError(`credential_unavailable: no credential for ${provider}`)
}

export function providerWriteFence(
  db: ManagementDb,
  provider: string,
  creator?: string,
  creatorVersion?: number,
) {
  const operationId = crypto.randomUUID()
  return [
    prepareQuery(db, queries.insertProviderWriteFence, {
      operationId,
      provider,
      creator: creator ?? null,
      creatorVersion: creatorVersion ?? null,
    }),
    prepareQuery(db, queries.deleteAgentWriteFence, { operationId }),
  ]
}

export function agentWriteFence(
  db: ManagementDb,
  agentId: string,
  expectedDisplayName: string | null = null,
): readonly [open: D1PreparedStatement, close: D1PreparedStatement] {
  const operationId = crypto.randomUUID()
  return [
    prepareQuery(db, queries.insertAgentWriteFence, { operationId, agentId, expectedDisplayName }),
    prepareQuery(db, queries.deleteAgentWriteFence, { operationId }),
  ] as const
}

export async function currentSettingsByAgentIds(
  db: ManagementDb,
  agentIds: readonly string[],
): Promise<Map<string, string>> {
  if (agentIds.length === 0) return new Map()
  const rows = await queries.listCurrentConfigVersionsByAgentIds.run(db, {
    agentIdsJson: JSON.stringify(agentIds),
  })
  return new Map(rows.map((row) => [row.agentId, row.settingsJson]))
}

export async function listRegistryAgentsByIds(
  db: ManagementDb,
  agentIds: readonly string[],
): Promise<AgentRow[]> {
  if (agentIds.length === 0) return []
  const rows = await queries.listAgentsByIds.run(db, { agentIdsJson: JSON.stringify(agentIds) })
  return rows.map(parseAgentRow)
}
