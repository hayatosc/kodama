import { versionRow } from '../../registry/versions.ts'
import { pushDesired } from '../../registry/agents.ts'
import { listRegistryAgents } from '../../registry/registry-db.ts'
import type { ManagementCall } from '../../registry/call.ts'
import { errorText } from '../../../shared/errors.ts'
import { mcpCatalogTools, mcpServer } from './catalog.ts'
import { assignMcp, unassignMcp } from './servers.ts'
import type { McpSyncPolicyFence } from './servers.ts'
import {
  isTargetVersionApplied,
  parseSyncToolIds,
  readAgentMcpEntries,
  resolvePinnedCredentialId,
  selectionMatches,
  selectionPolicy,
  type AgentMcpEntries,
  type McpAgentSyncCounts,
} from './sync-policy.ts'

export async function applyServerSyncPolicyToActiveAgents(
  call: ManagementCall,
  kek: string,
  serverId: string,
  preferredCredentialId?: string,
  expectedSyncVersion?: number,
): Promise<McpAgentSyncCounts> {
  const server = await mcpServer(call.db, serverId)
  const tools = await mcpCatalogTools(call.db, serverId)
  if (!server.enabled || !server.syncEnabled || !server.catalogDigest) {
    return {
      committedAgents: 0,
      appliedAgents: 0,
      pendingAgents: 0,
      failedAgents: 0,
      assignedAgents: 0,
    }
  }

  const activeAgents = await listRegistryAgents(call.db, { kind: 'working', status: 'active' })
  if (expectedSyncVersion !== undefined && server.syncVersion !== expectedSyncVersion) {
    return {
      committedAgents: 0,
      appliedAgents: 0,
      pendingAgents: 0,
      failedAgents: activeAgents.length,
      assignedAgents: 0,
    }
  }

  const validTools = tools.filter((tool) => tool.rejection === null && tool.present)
  const validToolIds = new Set(validTools.map((tool) => tool.toolId))
  const policy = selectionPolicy(server, validTools)
  const savedIds = parseSyncToolIds(server.syncToolIdsJson) ?? []
  const enabledToolIds = [...new Set(savedIds.filter((id) => validToolIds.has(id)))]
  const readOnly = server.syncReadOnly
  const fence: McpSyncPolicyFence = {
    revision: server.revision,
    syncVersion: server.syncVersion,
    expectedCatalogVersion: server.catalogVersion,
    requireEnabled: true,
    requireSyncEnabled: true,
    preserveDenies: true,
  }

  const activeCredentialId =
    enabledToolIds.length > 0
      ? await resolvePinnedCredentialId(
          call,
          serverId,
          preferredCredentialId ?? server.syncCredentialId,
        )
      : undefined
  if (enabledToolIds.length > 0 && !activeCredentialId) {
    return {
      committedAgents: 0,
      appliedAgents: 0,
      pendingAgents: 0,
      failedAgents: activeAgents.length,
      assignedAgents: 0,
    }
  }

  let committedAgents = 0
  let appliedAgents = 0
  let pendingAgents = 0
  let failedAgents = 0

  for (let index = 0; index < activeAgents.length; index += 1) {
    const agent = activeAgents[index]
    if (!agent) continue

    let current: AgentMcpEntries
    try {
      const previous = await versionRow(call.db, agent.agentId, agent.currentVersion)
      if (!previous) {
        failedAgents += 1
        continue
      }
      current = readAgentMcpEntries(previous.settingsJson, serverId)
    } catch {
      failedAgents += 1
      continue
    }

    if (enabledToolIds.length === 0) {
      const matchesEmpty = (entries: AgentMcpEntries) => entries.selected.length === 0
      if (current.selected.length === 0) {
        committedAgents += 1
        if (agent.appliedVersion >= agent.currentVersion) {
          appliedAgents += 1
        } else {
          const apply = await pushDesired(call, agent.agentId).catch(() => undefined)
          if (
            await isTargetVersionApplied(
              call,
              agent.agentId,
              serverId,
              agent.currentVersion,
              apply,
              matchesEmpty,
            )
          ) {
            appliedAgents += 1
          } else {
            pendingAgents += 1
          }
        }
        continue
      }
      try {
        const res = await unassignMcp(call, agent.agentId, serverId, fence)
        committedAgents += 1
        if (
          await isTargetVersionApplied(
            call,
            agent.agentId,
            serverId,
            res.version,
            res.apply,
            matchesEmpty,
          )
        ) {
          appliedAgents += 1
        } else {
          pendingAgents += 1
        }
      } catch (error) {
        if (/mcp_commit_authorized/u.test(errorText(error))) {
          const latest = await mcpServer(call.db, serverId)
          if (
            !latest.enabled ||
            !latest.syncEnabled ||
            !latest.catalogDigest ||
            latest.revision !== server.revision ||
            latest.syncVersion !== server.syncVersion ||
            latest.catalogVersion !== server.catalogVersion
          ) {
            failedAgents += activeAgents.length - index
            break
          }
        }
        failedAgents += 1
      }
      continue
    }

    if (!activeCredentialId) {
      failedAgents += 1
      continue
    }

    const expectedSelection = {
      serverRevision: server.revision,
      credentialId: activeCredentialId,
      toolIds: enabledToolIds,
      policy,
    }
    const matchesSelected = (entries: AgentMcpEntries) =>
      selectionMatches(entries, expectedSelection)

    if (matchesSelected(current)) {
      committedAgents += 1
      if (agent.appliedVersion >= agent.currentVersion) {
        appliedAgents += 1
      } else {
        const apply = await pushDesired(call, agent.agentId).catch(() => undefined)
        if (
          await isTargetVersionApplied(
            call,
            agent.agentId,
            serverId,
            agent.currentVersion,
            apply,
            matchesSelected,
          )
        ) {
          appliedAgents += 1
        } else {
          pendingAgents += 1
        }
      }
      continue
    }

    try {
      const res = await assignMcp(
        call,
        kek,
        {
          serverId,
          credentialId: activeCredentialId,
          agentId: agent.agentId,
          toolIds: enabledToolIds,
          catalogDigest: server.catalogDigest,
          readOnly,
        },
        undefined,
        fence,
      )
      committedAgents += 1
      if (
        await isTargetVersionApplied(
          call,
          agent.agentId,
          serverId,
          res.version,
          res.apply,
          matchesSelected,
        )
      ) {
        appliedAgents += 1
      } else {
        pendingAgents += 1
      }
    } catch (error) {
      if (/mcp_commit_authorized/u.test(errorText(error))) {
        const latest = await mcpServer(call.db, serverId)
        if (
          !latest.enabled ||
          !latest.syncEnabled ||
          !latest.catalogDigest ||
          latest.revision !== server.revision ||
          latest.syncVersion !== server.syncVersion ||
          latest.catalogVersion !== server.catalogVersion
        ) {
          failedAgents += activeAgents.length - index
          break
        }
      }
      failedAgents += 1
    }
  }

  return {
    committedAgents,
    appliedAgents,
    pendingAgents,
    failedAgents,
    assignedAgents: enabledToolIds.length > 0 ? committedAgents : 0,
  }
}
