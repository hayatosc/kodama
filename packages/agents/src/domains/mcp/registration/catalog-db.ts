import type { ManagementDb } from '../../registry/db.ts'
import { prepareQuery } from '../../../shared/reylo.ts'
import { uuidv7 } from '../../../shared/uuid.ts'
import { queries } from './queries/index.ts'

export function insertMcpCommitStatement(
  db: ManagementDb,
  operationId: string,
  createdAt: number,
): D1PreparedStatement {
  return prepareQuery(db, queries.insertMcpCommit, { operationId, createdAt })
}

export function requireMcpTransition(
  db: ManagementDb,
  transition: D1PreparedStatement,
  operationId: string,
  createdAt: number,
): D1PreparedStatement[] {
  return [
    transition,
    prepareQuery(db, queries.insertCommitMcpTransition, { operationId, createdAt }),
  ]
}

export async function findMcpServerById(db: ManagementDb, serverId: string) {
  return (await queries.getMcpServerById.run(db, { serverId })) ?? undefined
}

export async function findMcpServerByEndpoint(db: ManagementDb, endpoint: string) {
  return (await queries.getMcpServerByEndpoint.run(db, { endpoint })) ?? undefined
}

export async function listMcpServers(db: ManagementDb) {
  return queries.listMcpServers.run(db)
}

export async function listMcpToolNames(db: ManagementDb) {
  return queries.listMcpToolNames.run(db)
}

export async function listMcpServersByName(db: ManagementDb, name: string) {
  return queries.listMcpServersByName.run(db, { name })
}

export function insertMcpServerStatement(
  db: ManagementDb,
  params: {
    serverId: string
    shortId: string
    name: string
    endpoint: string
    createdAt: number
    updatedAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertMcpServer, params)
}

export async function listMcpConfigUsers(db: ManagementDb, serverId: string) {
  return queries.listMcpConfigUsers.run(db, { serverId })
}

export function resetMcpServerStatements(
  db: ManagementDb,
  params: { serverId: string; operationId: string; createdAt: number },
  remove: boolean,
) {
  const key = { serverId: params.serverId }
  // Reject the batch if another agent selected this server after we read the configurations.
  return [
    prepareQuery(db, queries.insertCommitMcpDetached, params),
    prepareQuery(db, queries.deleteMcpServerAssignments, key),
    prepareQuery(db, queries.deleteMcpServerGrants, key),
    prepareQuery(db, queries.deleteMcpServerTransactions, key),
    prepareQuery(db, queries.deleteMcpServerClients, key),
    prepareQuery(db, queries.deleteMcpServerSecrets, key),
    prepareQuery(db, queries.deleteMcpServerProposals, key),
    prepareQuery(db, queries.updateFailMcpServerRequests, key),
    prepareQuery(db, queries.deleteMcpServerTools, key),
    ...(remove ? [prepareQuery(db, queries.deleteMcpServer, key)] : []),
  ]
}

export function updateMcpServerStatement(
  db: ManagementDb,
  params: {
    name: string
    endpoint: string
    enabled: boolean
    explicitlyDisabled: number | null
    revision: number
    catalogDigest: string | null
    iconDataUrl?: string | null
    resetSyncPolicy: boolean
    catalogVersion: number
    updatedAt: number
    serverId: string
  },
): D1PreparedStatement {
  const { resetSyncPolicy, iconDataUrl, ...rest } = params
  return prepareQuery(db, queries.updateMcpServer, {
    ...rest,
    resetSyncPolicy: Number(resetSyncPolicy),
    iconDataUrl: iconDataUrl ?? null,
  })
}

/** Prepare a statement persisting the server-level durable MCP synchronization policy. */
export function updateMcpServerSyncPolicyStatement(
  db: ManagementDb,
  params: {
    syncToolIdsJson: string
    syncReadOnly: boolean
    syncCredentialId: string | null
    updatedAt: number
    serverId: string
    revision: number
    expectedSyncVersion: number
    expectedCatalogVersion?: number | null
  },
): D1PreparedStatement {
  const { expectedCatalogVersion, ...rest } = params
  return prepareQuery(db, queries.updateMcpServerSyncPolicy, {
    ...rest,
    expectedCatalogVersion: expectedCatalogVersion ?? null,
  })
}

/** Prepare a commit fence verifying sync_enabled, sync_version, revision, catalog_version, and enabled state. */
export function commitMcpSyncPolicyStatement(
  db: ManagementDb,
  params: {
    operationId: string
    serverId: string
    revision: number
    syncVersion: number
    requireEnabled: boolean
    requireSyncEnabled?: boolean
    expectedCatalogVersion?: number | null
    createdAt: number
  },
): D1PreparedStatement {
  const { requireEnabled, requireSyncEnabled, expectedCatalogVersion, ...rest } = params
  return prepareQuery(db, queries.insertCommitMcpSyncPolicy, {
    ...rest,
    requireEnabled: Number(requireEnabled),
    requireSyncEnabled: Number(requireSyncEnabled ?? true),
    expectedCatalogVersion: expectedCatalogVersion ?? null,
  })
}

export function commitMcpServerStateStatement(
  db: ManagementDb,
  params: {
    operationId: string
    serverId: string
    revision: number
    catalogVersion: number
    credentialId?: string
    createdAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertCommitMcpServerState, params)
}

export function guardMcpRevision(db: ManagementDb, server: { serverId: string; revision: number }) {
  return commitMcpServerRevisionStatement(db, {
    operationId: uuidv7(),
    serverId: server.serverId,
    revision: server.revision,
    createdAt: Date.now(),
  })
}

export function commitMcpServerRevisionStatement(
  db: ManagementDb,
  params: { operationId: string; serverId: string; revision: number; createdAt: number },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertCommitMcpServerRevision, params)
}

export function disableMcpServerStatement(
  db: ManagementDb,
  params: { nextRevision: number; updatedAt: number; serverId: string; expectedRevision: number },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateDisableMcpServer, params)
}

export function publishMcpServerStatement(
  db: ManagementDb,
  params: {
    catalogDigest: string
    catalogVersion: number
    inspectedAt: number
    stale: boolean
    iconDataUrl?: string | null
    updatedAt: number
    serverId: string
    revision: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.updatePublishMcpServer, {
    ...params,
    iconDataUrl: params.iconDataUrl ?? null,
  })
}

export async function recordMcpInspectionError(
  db: ManagementDb,
  params: { inspectionError: string; serverId: string; revision: number; catalogVersion: number },
): Promise<void> {
  await queries.updateRecordMcpInspectionError.run(db, params)
}

export async function findMcpDefinition(db: ManagementDb, digest: string) {
  return (await queries.getMcpDefinition.run(db, { digest })) ?? undefined
}

export function insertMcpDefinitionIgnoreStatement(
  db: ManagementDb,
  digest: string,
  definitionJson: string,
): D1PreparedStatement {
  return prepareQuery(db, queries.insertMcpDefinitionIgnore, { digest, definitionJson })
}

export async function findMcpToolById(db: ManagementDb, toolId: string) {
  return (await queries.getMcpToolById.run(db, { toolId })) ?? undefined
}

export async function listMcpToolsPresent(db: ManagementDb, serverId: string) {
  return queries.listMcpToolsPresent.run(db, { serverId })
}

export async function listMcpToolsByServer(db: ManagementDb, serverId: string) {
  return queries.listMcpToolsByServer.run(db, { serverId })
}

export function markMcpToolsAbsentStatement(
  db: ManagementDb,
  serverId: string,
): D1PreparedStatement {
  return prepareQuery(db, queries.updateMarkMcpToolsAbsent, { serverId })
}

export function upsertMcpToolStatement(
  db: ManagementDb,
  params: {
    toolId: string
    serverId: string
    remoteName: string
    modelName: string
    serverRevision: number
    digest: string
    definitionJson: string
    rejection: string | null
    present: boolean
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertMcpToolUpsert, params)
}

export async function findMcpAssignment(db: ManagementDb, agentId: string, toolId: string) {
  return (await queries.getMcpAssignment.run(db, { agentId, toolId })) ?? undefined
}

export async function listMcpAssignmentAgentIds(db: ManagementDb, credentialId: string) {
  return queries.listMcpAssignmentAgentIds.run(db, { credentialId })
}

export function deleteMcpAssignmentsByServerStatement(
  db: ManagementDb,
  agentId: string,
  serverId: string,
): D1PreparedStatement {
  return prepareQuery(db, queries.deleteMcpAssignmentsByServer, { agentId, serverId })
}

export function deleteUnassignedMcpGrantsStatement(
  db: ManagementDb,
  agentId: string,
  serverId: string,
): D1PreparedStatement {
  return prepareQuery(db, queries.deleteUnassignedMcpGrants, { agentId, serverId })
}

export function insertMcpAssignmentStatement(
  db: ManagementDb,
  params: {
    agentId: string
    toolId: string
    serverId: string
    serverRevision: number
    digest: string
    credentialId: string
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertMcpAssignment, params)
}

export async function findMcpGrantedCredential(
  db: ManagementDb,
  agentId: string,
  credentialId: string,
  serverId: string,
) {
  return (
    (await queries.getMcpGrantedCredential.run(db, { agentId, credentialId, serverId })) ??
    undefined
  )
}

export async function findWorkingAgent(db: ManagementDb, agentId: string) {
  return (await queries.getWorkingAgent.run(db, { agentId })) ?? undefined
}

export async function findActiveWorkingAgent(db: ManagementDb, agentId: string) {
  return (await queries.getActiveWorkingAgent.run(db, { agentId })) ?? undefined
}

export function commitMcpAgentVersionStatement(
  db: ManagementDb,
  params: { operationId: string; agentId: string; currentVersion: number; createdAt: number },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertCommitMcpAgentVersion, params)
}

export function commitMcpAssignStatement(
  db: ManagementDb,
  params: {
    operationId: string
    serverId: string
    revision: number
    catalogVersion: number
    agentId: string
    currentVersion: number
    credentialId: string
    createdAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertCommitMcpAssign, params)
}

export async function markMcpServerStale(
  db: ManagementDb,
  serverId: string,
  revision: number,
): Promise<void> {
  await queries.updateMarkMcpServerStale.run(db, { serverId, revision })
}

export async function listMcpCatalogNotices(db: ManagementDb, agentId: string, serverId: string) {
  return queries.listMcpCatalogNotices.run(db, { agentId, serverId })
}

export async function findMcpCredentialNotice(
  db: ManagementDb,
  agentId: string,
  credentialId: string,
) {
  return (await queries.getMcpCredentialNotice.run(db, { agentId, credentialId })) ?? undefined
}

export async function listMcpRevocationRecipients(db: ManagementDb, limit: number) {
  return queries.listMcpRevocationRecipients.run(db, { limit })
}

export async function moveMcpRevocationCursor(
  db: ManagementDb,
  agentId: string,
  credentialId: string,
) {
  await queries.insertMcpRevocationCursor.run(db, { agentId, credentialId })
}

export async function listMcpCatalogRecipientPage(db: ManagementDb, limit: number) {
  return queries.listMcpCatalogRecipientPage.run(db, { limit })
}

export async function moveMcpCatalogNoticeCursor(
  db: ManagementDb,
  serverId: string,
  agentId: string,
) {
  await queries.insertMcpCatalogNoticeCursor.run(db, { serverId, agentId })
}

export async function listMcpNoticeRecipients(db: ManagementDb, serverId: string) {
  return queries.listMcpNoticeRecipients.run(db, { serverId })
}
