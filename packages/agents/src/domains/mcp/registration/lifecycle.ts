import { auditStatement } from '../../registry/audit.ts'
import { parseSettings } from '../../registry/config.ts'
import { versionRow, writeVersionStatements } from '../../registry/versions.ts'
import type { ManagementCall } from '../../registry/call.ts'
import { runBatch } from '../../../shared/reylo.ts'
import { uuidv7 } from '../../../shared/uuid.ts'
import {
  commitMcpAgentVersionStatement,
  commitMcpServerRevisionStatement,
  commitMcpSyncPolicyStatement,
  deleteMcpAssignmentsByServerStatement,
  deleteUnassignedMcpGrantsStatement,
  disableMcpServerStatement,
  findWorkingAgent,
  resetMcpServerStatements,
} from './catalog-db.ts'
import { mcpServer } from './catalog.ts'
import { notifyMcpAssignments, pushDesiredSafe } from './server-shared.ts'
import type { McpSyncPolicyFence } from './server-shared.ts'

export async function disableMcp(call: ManagementCall, serverId: string) {
  const server = await mcpServer(call.db, serverId)
  await runBatch(call.db, [
    commitMcpServerRevisionStatement(call.db, {
      operationId: uuidv7(),
      serverId,
      revision: server.revision,
      createdAt: Date.now(),
    }),
    disableMcpServerStatement(call.db, {
      nextRevision: server.revision + 1,
      updatedAt: call.now,
      serverId,
      expectedRevision: server.revision,
    }),
    auditStatement(call.db, {
      opId: uuidv7(),
      at: call.now,
      source: call.source,
      action: 'mcp.disable',
      targetKind: 'system',
      targetId: serverId,
      detail: { revision: server.revision + 1 },
    }),
  ])
  await notifyMcpAssignments(call, serverId)
  return { serverId, enabled: false }
}

/** Remove the live reference before push; the old applied version is already unable to send. */

export async function unassignMcp(
  call: ManagementCall,
  agentId: string,
  serverId: string,
  syncPolicyFence?: McpSyncPolicyFence,
) {
  const plan = await prepareUnassignment(call, agentId, serverId, syncPolicyFence)
  await runBatch(call.db, plan.statements)
  return plan.apply()
}

export async function prepareMcpReset(
  call: ManagementCall,
  serverId: string,
  remove: boolean,
  users: readonly { agentId: string }[],
) {
  const plans = await Promise.all(
    users.map(({ agentId }) => prepareUnassignment(call, agentId, serverId)),
  )
  return {
    statements: [
      ...plans.flatMap((plan) => plan.statements),
      ...resetMcpServerStatements(
        call.db,
        { serverId, operationId: uuidv7(), createdAt: call.now },
        remove,
      ),
    ],
    async apply() {
      for (const plan of plans) await plan.apply()
    },
  }
}

async function prepareUnassignment(
  call: ManagementCall,
  agentId: string,
  serverId: string,
  syncPolicyFence?: McpSyncPolicyFence,
) {
  const agent = await findWorkingAgent(call.db, agentId)
  if (!agent) throw new Error('mcp_agent_unavailable')
  const previous = await versionRow(call.db, agentId, agent.currentVersion)
  if (!previous) throw new Error('mcp_agent_config_missing')
  const settings = parseSettings(call.models, JSON.parse(previous.settingsJson))
  const removed = (settings.mcp ?? []).filter((tool) => tool.serverId === serverId)
  const names = new Set(removed.map((tool) => tool.modelName))
  const nextToolPolicy: Record<string, 'allow' | 'ask' | 'auto' | 'deny'> = {}
  for (const [toolName, policy] of Object.entries(settings.toolPolicy ?? {})) {
    if (!names.has(toolName) || (syncPolicyFence?.preserveDenies && policy === 'deny')) {
      nextToolPolicy[toolName] = policy
    }
  }
  const updated = parseSettings(call.models, {
    ...settings,
    mcp: (settings.mcp ?? []).filter((tool) => tool.serverId !== serverId),
    tools: settings.tools.filter((tool) => !names.has(tool)),
    toolPolicy: Object.keys(nextToolPolicy).length > 0 ? nextToolPolicy : undefined,
  })
  const commitNow = Date.now()
  const statements = [
    commitMcpAgentVersionStatement(call.db, {
      operationId: uuidv7(),
      agentId,
      currentVersion: agent.currentVersion,
      createdAt: commitNow,
    }),
    ...(syncPolicyFence
      ? [
          commitMcpSyncPolicyStatement(call.db, {
            operationId: uuidv7(),
            serverId,
            revision: syncPolicyFence.revision,
            syncVersion: syncPolicyFence.syncVersion,
            requireEnabled: syncPolicyFence.requireEnabled ?? true,
            requireSyncEnabled: syncPolicyFence.requireSyncEnabled ?? true,
            expectedCatalogVersion: syncPolicyFence.expectedCatalogVersion ?? null,
            createdAt: commitNow,
          }),
        ]
      : []),
    ...writeVersionStatements(
      call.db,
      { source: call.source, now: call.now, opId: uuidv7() },
      agentId,
      agent.currentVersion,
      updated,
      { comment: 'Operator removed MCP assignment' },
    ),
    deleteMcpAssignmentsByServerStatement(call.db, agentId, serverId),
    deleteUnassignedMcpGrantsStatement(call.db, agentId, serverId),
    auditStatement(call.db, {
      opId: uuidv7(),
      at: call.now,
      source: call.source,
      action: 'mcp.unassign',
      targetKind: 'agent',
      targetId: agentId,
      detail: { serverId, origin: 'rpc' },
    }),
  ]
  return {
    statements,
    async apply() {
      const apply = await pushDesiredSafe(call, agentId, agent.appliedVersion)
      return { agentId, version: agent.currentVersion + 1, apply }
    },
  }
}
