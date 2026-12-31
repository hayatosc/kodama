import { auditStatement } from '../../control-plane/audit.service.ts'
import { parseStoredSettings } from '../../control-plane/config.ts'
import type { ManagementDb } from '../../control-plane/db.ts'
import { findAgentById } from '../../control-plane/registry.repository.ts'
import { versionRow } from '../../control-plane/versions.service.ts'
import { runBatch } from '../../lib/reylo.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import type { McpToolSelection } from '../../protocol.ts'
import { alternatePresetEndpoint, findMcpPreset } from '../presets.ts'
import {
  findMcpAssignment,
  findMcpDefinition,
  findMcpGrantedCredential,
  findMcpServerByEndpoint,
  findMcpServerById,
  findMcpToolById,
  insertMcpCommitStatement,
  insertMcpServerStatement,
  listMcpServers,
  listMcpServersByName,
  listMcpToolsPresent,
} from './catalog.repository.ts'
import { consumeMcpIntent, mcpIntentAudit } from './intents.service.ts'
import type { McpIntent } from './intents.service.ts'
import { insertMcpRequestStatement } from './requests.repository.ts'

export function mcpCommit(db: ManagementDb, operationId: string): D1PreparedStatement {
  return insertMcpCommitStatement(db, operationId, Date.now())
}

export async function mcpServer(db: ManagementDb, serverId: string, expectedRevision?: number) {
  const server = await findMcpServerById(db, serverId)
  if (!server) throw new Error('mcp_server_not_found')
  if (expectedRevision !== undefined && server.revision !== expectedRevision)
    throw new Error('mcp_server_changed')
  return server
}

export async function listMcpCatalog(db: ManagementDb) {
  return listMcpServers(db)
}

export async function resolveMcpName(db: ManagementDb, name: string) {
  const rows = await listMcpServersByName(db, name)
  return rows.length === 1 ? rows[0] : undefined
}

export function catalogEndpoint(endpoint: string): string {
  return findMcpPreset(endpoint)?.endpoint ?? endpoint
}

export async function findCatalogServer(db: ManagementDb, canonicalEndpoint: string) {
  const server = await findMcpServerByEndpoint(db, canonicalEndpoint)
  if (server) return server
  const preset = findMcpPreset(canonicalEndpoint)
  if (preset) return findMcpServerByEndpoint(db, alternatePresetEndpoint(preset))
  return undefined
}

export async function registerMcpCatalog(
  db: ManagementDb,
  name: string,
  suppliedEndpoint: string,
  now: number,
  intent?: McpIntent & { requestId: string },
) {
  if (
    intent &&
    (intent.instruction.operation !== 'register' ||
      intent.instruction.name !== name ||
      (intent.instruction.endpoint && intent.instruction.endpoint !== suppliedEndpoint))
  )
    throw new Error('mcp_intent_mismatch')
  const endpoint = catalogEndpoint(suppliedEndpoint)
  const previous = await findCatalogServer(db, endpoint)
  const serverId = previous?.serverId ?? uuidv7(now)
  const request = intent
    ? insertMcpRequestStatement(db, {
        requestId: intent.requestId,
        sourceAgentId: intent.sourceAgentId,
        conversationId: intent.conversationId,
        entryId: intent.entryId,
        submissionId: intent.submissionId,
        serverId,
        serverRevision: previous?.revision ?? 1,
        credentialId: null,
        status: 'registered_unverified',
        name,
        notifiedAt: null,
        expiresAt: intent.expiresAt,
        createdAt: now,
      })
    : undefined
  if (previous) {
    if (intent && request)
      await runBatch(db, [
        mcpCommit(db, `mcp.register.chat:${intent.intentId}`),
        ...consumeMcpIntent(db, intent),
        request,
        auditStatement(db, {
          opId: `mcp.register.chat:${intent.intentId}`,
          at: now,
          source: 'operator',
          action: 'mcp.register',
          targetKind: 'system',
          targetId: serverId,
          detail: mcpIntentAudit(intent),
        }),
      ])
    return previous
  }
  const shortId = serverId.replaceAll('-', '').slice(12)
  await runBatch(db, [
    mcpCommit(db, `mcp.register:${serverId}`),
    ...(intent ? consumeMcpIntent(db, intent) : []),
    ...(request ? [request] : []),
    insertMcpServerStatement(db, {
      serverId,
      shortId,
      name,
      endpoint,
      createdAt: now,
      updatedAt: now,
    }),
    auditStatement(db, {
      opId: `mcp.register:${serverId}`,
      at: now,
      source: 'operator',
      action: 'mcp.register',
      targetKind: 'system',
      targetId: serverId,
      detail: { revision: 1, ...(intent ? mcpIntentAudit(intent) : { origin: 'rpc' }) },
    }),
  ])
  return mcpServer(db, serverId)
}

export async function mcpDefinition(db: ManagementDb, digest: string) {
  const row = await findMcpDefinition(db, digest)
  if (!row) throw new Error('mcp_definition_missing')
  const value: unknown = JSON.parse(row.definitionJson)
  return value
}

export async function guardMcpSelection(
  db: ManagementDb,
  agentId: string,
  selected: McpToolSelection,
) {
  const [agent, server, tool, assignment, credential] = await Promise.all([
    findAgentById(db, agentId),
    findMcpServerById(db, selected.serverId),
    findMcpToolById(db, selected.toolId),
    findMcpAssignment(db, agentId, selected.toolId),
    findMcpGrantedCredential(db, agentId, selected.credentialId, selected.serverId),
  ])
  if (!agent || agent.kind !== 'working' || agent.status !== 'active')
    throw new Error('mcp_agent_unavailable')
  const desired = await versionRow(db, agent.agentId, agent.currentVersion)
  if (!desired) throw new Error('mcp_tool_disabled')
  const desiredSettings = parseStoredSettings(JSON.parse(desired.settingsJson))
  const pinned = desiredSettings.mcp?.find((candidate) => candidate.toolId === selected.toolId)
  if (
    !pinned ||
    pinned.modelName !== selected.modelName ||
    pinned.serverId !== selected.serverId ||
    pinned.serverRevision !== selected.serverRevision ||
    pinned.credentialId !== selected.credentialId ||
    pinned.digest !== selected.digest ||
    (pinned.readOnly === false) !== (selected.readOnly === false) ||
    !desiredSettings.tools.includes(selected.modelName) ||
    desiredSettings.toolPolicy?.[selected.modelName] === 'deny'
  )
    throw new Error('mcp_tool_disabled')
  if (!server) throw new Error('mcp_server_not_found')
  if (!tool || !tool.present || tool.rejection || tool.digest !== selected.digest)
    throw new Error('mcp_schema_changed')
  if (!credential) throw new Error('mcp_assignment_revoked')
  if (
    !server.enabled ||
    server.revision !== selected.serverRevision ||
    !tool ||
    !tool.present ||
    tool.rejection ||
    tool.serverId !== selected.serverId ||
    tool.digest !== selected.digest ||
    tool.modelName !== selected.modelName ||
    tool.serverRevision !== selected.serverRevision ||
    !assignment ||
    assignment.digest !== selected.digest ||
    assignment.credentialId !== selected.credentialId ||
    assignment.serverRevision !== selected.serverRevision
  )
    throw new Error('mcp_assignment_revoked')
  return { endpoint: server.endpoint, remoteName: tool.remoteName, desiredSettings }
}

export async function mcpCatalogTools(db: ManagementDb, serverId: string) {
  return listMcpToolsPresent(db, serverId)
}
