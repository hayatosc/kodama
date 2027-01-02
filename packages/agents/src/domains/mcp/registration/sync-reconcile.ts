import { listRegistryAgents } from '../../registry/registry-db.ts'
import { versionRow } from '../../registry/versions.ts'
import type { ManagementCall } from '../../registry/call.ts'
import { mcpCatalogTools, type mcpServer } from './catalog.ts'
import { unassignMcp } from './servers.ts'
import type { McpSyncPolicyFence } from './servers.ts'
import {
  parseSyncToolIds,
  readAgentMcpEntries,
  resolvePinnedCredentialId,
  selectionMatches,
  selectionPolicy,
  type AgentMcpEntries,
} from './sync-policy.ts'

export async function reconcileDisabledServerBeforeEnable(
  call: ManagementCall,
  server: Awaited<ReturnType<typeof mcpServer>>,
): Promise<void> {
  if (server.enabled || !server.syncEnabled) return
  const tools = await mcpCatalogTools(call.db, server.serverId)
  const validTools = tools.filter((tool) => tool.rejection === null && tool.present)
  const validToolIds = new Set(validTools.map((tool) => tool.toolId))
  const policy = selectionPolicy(server, validTools)
  const savedIds = parseSyncToolIds(server.syncToolIdsJson) ?? []
  const enabledToolIds = [...new Set(savedIds.filter((id) => validToolIds.has(id)))]
  const activeCredentialId =
    enabledToolIds.length > 0
      ? await resolvePinnedCredentialId(call, server.serverId, server.syncCredentialId)
      : undefined
  const workingAgents = (await listRegistryAgents(call.db, { kind: 'working' })).filter(
    (agent) => agent.status !== 'deleting' && agent.status !== 'deleted',
  )
  const fence: McpSyncPolicyFence = {
    revision: server.revision,
    syncVersion: server.syncVersion,
    expectedCatalogVersion: server.catalogVersion,
    requireEnabled: false,
    requireSyncEnabled: true,
    preserveDenies: true,
  }

  for (const agent of workingAgents) {
    let current: AgentMcpEntries
    try {
      const previous = await versionRow(call.db, agent.agentId, agent.currentVersion)
      if (!previous) throw new Error('mcp_sync_reconcile_failed')
      current = readAgentMcpEntries(previous.settingsJson, server.serverId)
    } catch {
      throw new Error('mcp_sync_reconcile_failed')
    }
    if (current.selected.length === 0) continue

    const matchesPolicy =
      enabledToolIds.length > 0 &&
      activeCredentialId !== undefined &&
      selectionMatches(current, {
        serverRevision: server.revision,
        credentialId: activeCredentialId,
        toolIds: enabledToolIds,
        policy,
      })
    if (matchesPolicy) continue

    try {
      await unassignMcp(call, agent.agentId, server.serverId, fence)
    } catch {
      throw new Error('mcp_sync_reconcile_failed')
    }
  }
}
