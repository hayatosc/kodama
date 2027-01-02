import { auditStatement } from '../../registry/audit.ts'
import { parseSettings } from '../../registry/config.ts'
import { versionRow, writeVersionStatements } from '../../registry/versions.ts'
import type { ManagementCall } from '../../registry/call.ts'
import { insertCredentialGrantIgnoreStatement } from '../../credentials/grants.ts'
import { runBatch } from '../../../shared/reylo.ts'
import { uuidv7 } from '../../../shared/uuid.ts'
import { MCP_TOOL_LIMIT } from '../../../protocol.ts'
import { mcpToken } from '../authorization/vault.ts'
import {
  commitMcpAssignStatement,
  commitMcpSyncPolicyStatement,
  deleteMcpAssignmentsByServerStatement,
  deleteUnassignedMcpGrantsStatement,
  findWorkingAgent,
  insertMcpAssignmentStatement,
} from './catalog-db.ts'
import { mcpCatalogTools } from './catalog.ts'
import { isReadOnlyMcpTool } from './definitions.ts'
import { consumeMcpIntent, mcpIntentAudit } from './intents.ts'
import type { McpIntent } from './intents.ts'
import { commitMcpProposalStatement, findMcpProposal } from './requests.ts'
import { creationAssignmentId, pushDesiredSafe } from './server-shared.ts'
import type { McpSyncPolicyFence } from './server-shared.ts'

export async function assignMcp(
  call: ManagementCall,
  kek: string,
  input: {
    serverId: string
    credentialId: string
    agentId: string
    toolIds: string[]
    catalogDigest: string
    readOnly?: boolean
  },
  intent?: McpIntent,
  syncPolicyFence?: McpSyncPolicyFence,
) {
  const readOnly = input.readOnly ?? true
  if (intent && !readOnly) throw new TypeError('mcp_selection_invalid')
  if (intent) {
    const instruction = intent.instruction
    if (
      instruction.operation !== 'assign' ||
      instruction.agentId !== input.agentId ||
      JSON.stringify(instruction.toolIds) !== JSON.stringify([...input.toolIds].sort())
    )
      throw new Error('mcp_intent_mismatch')
    const proposal = await findMcpProposal(call.db, instruction.proposalId)
    if (
      !proposal ||
      proposal.sourceAgentId !== intent.sourceAgentId ||
      proposal.conversationId !== intent.conversationId ||
      proposal.agentId !== input.agentId ||
      proposal.serverId !== input.serverId ||
      proposal.credentialId !== input.credentialId ||
      proposal.catalogDigest !== input.catalogDigest ||
      proposal.expiresAt <= Date.now()
    )
      throw new Error('mcp_proposal_expired')
    const toolIds: unknown = JSON.parse(proposal.toolIdsJson)
    if (!Array.isArray(toolIds) || input.toolIds.some((id) => !toolIds.includes(id)))
      throw new Error('mcp_selection_invalid')
  }
  const { server, value } = await mcpToken(call.db, kek, input.serverId, input.credentialId)
  if (!server.enabled || server.catalogDigest !== input.catalogDigest)
    throw new Error('mcp_catalog_changed')
  if (
    typeof readOnly !== 'boolean' ||
    input.toolIds.length === 0 ||
    input.toolIds.length > MCP_TOOL_LIMIT ||
    new Set(input.toolIds).size !== input.toolIds.length
  )
    throw new TypeError('mcp_selection_invalid')
  const agent = await findWorkingAgent(call.db, input.agentId)
  if (!agent || agent.status !== 'active') throw new Error('mcp_agent_unavailable')
  if (
    syncPolicyFence?.creationVersion !== undefined &&
    agent.currentVersion !== syncPolicyFence.creationVersion
  )
    throw new Error('mcp_creation_version_changed')
  const catalog = await mcpCatalogTools(call.db, input.serverId)
  const selected = input.toolIds.map((id) => {
    const tool = catalog.find((entry) => entry.toolId === id)
    if (!tool || tool.rejection || tool.serverRevision !== server.revision)
      throw new Error('mcp_tool_unavailable')
    return {
      toolId: tool.toolId,
      modelName: tool.modelName,
      digest: tool.digest,
      serverId: server.serverId,
      serverRevision: server.revision,
      credentialId: input.credentialId,
      ...(isReadOnlyMcpTool(server.endpoint, readOnly, tool.definitionJson)
        ? {}
        : { readOnly: false }),
    }
  })
  if (
    value.expiresAt !== null &&
    value.expiresAt <= call.now &&
    (value.kind !== 'mcp_oauth' || !value.refresh)
  )
    throw new Error('mcp_reauth_required')
  const previous = await versionRow(call.db, agent.agentId, agent.currentVersion)
  if (!previous) throw new Error('mcp_agent_config_missing')
  const settings = parseSettings(call.models, JSON.parse(previous.settingsJson))
  const oldNames = new Set(
    settings.mcp?.filter((tool) => tool.serverId === server.serverId).map((tool) => tool.modelName),
  )
  const selectedNames = new Set(selected.map((tool) => tool.modelName))
  const nextToolPolicy: Record<string, 'allow' | 'ask' | 'auto' | 'deny'> = {}
  for (const [name, policy] of Object.entries(settings.toolPolicy ?? {})) {
    if (
      !oldNames.has(name) ||
      (policy === 'ask' && selectedNames.has(name)) ||
      (policy === 'deny' && (syncPolicyFence?.preserveDenies || selectedNames.has(name)))
    ) {
      nextToolPolicy[name] = policy
    }
  }
  for (const tool of selected) {
    if (tool.readOnly === false) nextToolPolicy[tool.modelName] ??= 'auto'
  }
  const updated = parseSettings(call.models, {
    ...settings,
    mcp: [...(settings.mcp ?? []).filter((tool) => tool.serverId !== server.serverId), ...selected],
    tools: [
      ...settings.tools.filter((name) => !oldNames.has(name)),
      ...(settings.disabledMcpServerIds?.includes(server.serverId)
        ? []
        : selected.map((tool) => tool.modelName)),
    ],
    toolPolicy: Object.keys(nextToolPolicy).length > 0 ? nextToolPolicy : undefined,
  })
  const commitNow = Date.now()
  await runBatch(call.db, [
    commitMcpAssignStatement(call.db, {
      operationId: uuidv7(),
      serverId: server.serverId,
      revision: server.revision,
      catalogVersion: server.catalogVersion,
      agentId: agent.agentId,
      currentVersion: agent.currentVersion,
      credentialId: input.credentialId,
      createdAt: commitNow,
    }),
    ...(syncPolicyFence
      ? [
          commitMcpSyncPolicyStatement(call.db, {
            operationId: uuidv7(),
            serverId: server.serverId,
            revision: syncPolicyFence.revision,
            syncVersion: syncPolicyFence.syncVersion,
            requireEnabled: syncPolicyFence.requireEnabled ?? true,
            requireSyncEnabled: syncPolicyFence.requireSyncEnabled ?? true,
            expectedCatalogVersion: syncPolicyFence.expectedCatalogVersion ?? null,
            createdAt: commitNow,
          }),
        ]
      : []),
    ...(intent ? consumeMcpIntent(call.db, intent) : []),
    ...(intent?.instruction.operation === 'assign'
      ? [
          commitMcpProposalStatement(call.db, {
            operationId: `proposal:${intent.instruction.proposalId}`,
            proposalId: intent.instruction.proposalId,
            sourceAgentId: intent.sourceAgentId,
            conversationId: intent.conversationId,
            createdAt: commitNow,
          }),
        ]
      : []),
    ...writeVersionStatements(
      call.db,
      { source: call.source, now: call.now, opId: uuidv7() },
      agent.agentId,
      agent.currentVersion,
      updated,
      {
        comment: readOnly
          ? 'Operator selected read-only MCP tools'
          : 'Operator selected write-capable MCP tools',
      },
    ),
    deleteMcpAssignmentsByServerStatement(call.db, agent.agentId, server.serverId),
    ...selected.map(({ modelName: _name, readOnly: _readOnly, ...selection }) =>
      insertMcpAssignmentStatement(call.db, { agentId: agent.agentId, ...selection }),
    ),
    deleteUnassignedMcpGrantsStatement(call.db, agent.agentId, server.serverId),
    insertCredentialGrantIgnoreStatement(call.db, input.credentialId, agent.agentId),
    auditStatement(call.db, {
      opId:
        syncPolicyFence?.creationVersion === undefined
          ? uuidv7()
          : creationAssignmentId(agent.agentId, agent.currentVersion + 1),
      at: call.now,
      source: call.source,
      action: 'mcp.assign',
      targetKind: 'agent',
      targetId: agent.agentId,
      detail: {
        serverId: server.serverId,
        credentialId: input.credentialId,
        toolIds: input.toolIds,
        catalogDigest: input.catalogDigest,
        readOnly,
        ...(intent ? mcpIntentAudit(intent) : { origin: 'rpc' }),
      },
    }),
  ])
  const apply = intent
    ? undefined
    : await pushDesiredSafe(call, agent.agentId, agent.appliedVersion)
  return { agentId: agent.agentId, version: agent.currentVersion + 1, apply }
}
