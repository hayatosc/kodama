/**
 * Server-only MCP synchronization helpers: auto-discover, auto-enable, and assign vetted tools across
 * all active working agents so operators do not configure agent bindings manually.
 *
 * @module
 */

import * as v from 'valibot'
import {
  McpAuthStatusSchema,
  McpManageStatusSchema,
  McpServerSchema,
  type McpServerSummary,
  type McpSyncResult,
} from '#shared/lib/mcp.js'
import type { AgentServiceRpc } from '#shared/api/agent-service.js'
import type { ConfigVersion } from '@kodama/agents/protocol'

export type McpSyncRpc = Pick<AgentServiceRpc, 'mcpManage' | 'mcpAuth' | 'listAgents' | 'getConfig'>

export interface SyncMcpServerOptions {
  serverId: string
  credentialId?: string
  discover?: boolean
  toolIds?: readonly string[]
  readOnly?: boolean
}

function summarizeConfigSelection(
  configs: readonly { agentId: string; config: ConfigVersion }[],
  serverId: string,
): {
  hasExistingSelection: boolean
  toolIds: string[]
  readOnly: boolean
  assignedAgents: Set<string>
} {
  const assignedAgents = new Set<string>()
  let firstTools: string[] | undefined
  let readOnly = true

  for (const entry of configs) {
    const selected = (entry.config.settings.mcp ?? []).filter((item) => item.serverId === serverId)
    if (selected.length === 0) continue
    assignedAgents.add(entry.agentId)
    if (!firstTools) {
      firstTools = selected.map((item) => item.toolId)
      readOnly = selected.every((item) => item.readOnly !== false)
    }
  }

  return {
    hasExistingSelection: firstTools !== undefined,
    toolIds: firstTools ?? [],
    readOnly,
    assignedAgents,
  }
}

/**
 * Synchronize one MCP server: optionally run discovery, ensure enabled once vetted, and assign its
 * enabled tools (defaulting to all non-rejected tools on initial connect) across all active working
 * agents.
 */
export async function syncMcpServerToAgents(
  rpc: McpSyncRpc,
  options: SyncMcpServerOptions,
): Promise<McpSyncResult> {
  const auth = v.parse(
    McpAuthStatusSchema,
    await rpc.mcpAuth({ operation: 'status', serverId: options.serverId }),
  )
  const activeCredential =
    (options.credentialId
      ? auth.credentials.find(
          (item) => item.credentialId === options.credentialId && item.status === 'active',
        )
      : undefined) ?? auth.credentials.find((item) => item.status === 'active')

  if (options.discover !== false) {
    await rpc.mcpManage({
      operation: 'discover',
      serverId: options.serverId,
      ...(activeCredential ? { credentialId: activeCredential.credentialId } : {}),
    })
  }

  const managed = v.parse(
    McpManageStatusSchema,
    await rpc.mcpManage({ operation: 'status', serverId: options.serverId }),
  )
  let server = managed.server
  if (!server.enabled && server.catalogDigest) {
    server = v.parse(
      McpServerSchema,
      await rpc.mcpManage({ operation: 'update', serverId: options.serverId, enabled: true }),
    )
  }

  const validToolIds = new Set(
    managed.tools.filter((tool) => tool.rejection === null).map((tool) => tool.toolId),
  )

  const agents = await rpc.listAgents({ kind: 'working' })
  const activeAgents = agents.filter((agent) => agent.status === 'active')
  const configResults = await Promise.allSettled(
    activeAgents.map(async (agent) => ({
      agentId: agent.agentId,
      config: await rpc.getConfig(agent.agentId),
    })),
  )
  const loadedConfigs = configResults.flatMap((entry) =>
    entry.status === 'fulfilled' ? [entry.value] : [],
  )
  const existing = summarizeConfigSelection(loadedConfigs, options.serverId)

  const readOnly = options.readOnly ?? existing.readOnly
  const desiredToolIds =
    options.toolIds !== undefined
      ? options.toolIds.filter((id) => validToolIds.has(id))
      : existing.hasExistingSelection
        ? existing.toolIds.filter((id) => validToolIds.has(id))
        : [...validToolIds]
  const enabledToolIds = [...new Set(desiredToolIds)]

  let assignedAgents = 0
  if (activeCredential && server.enabled && server.catalogDigest) {
    if (enabledToolIds.length > 0) {
      for (const agent of activeAgents) {
        await rpc.mcpManage({
          operation: 'assign',
          serverId: options.serverId,
          credentialId: activeCredential.credentialId,
          agentId: agent.agentId,
          toolIds: enabledToolIds,
          catalogDigest: server.catalogDigest,
          readOnly,
        })
        assignedAgents += 1
      }
    } else {
      for (const agentId of existing.assignedAgents) {
        await rpc.mcpManage({
          operation: 'unassign',
          serverId: options.serverId,
          agentId,
        })
      }
    }
  }

  return {
    server,
    tools: managed.tools,
    enabledToolIds,
    assignedAgents,
    readOnly,
  }
}

/**
 * Best-effort sync of every currently enabled MCP server onto a newly created, resumed, or restored
 * working agent. Never throws so lifecycle transitions succeed even if an external token expired.
 */
export async function syncAllEnabledMcpServersToAgent(
  rpc: McpSyncRpc,
  agentId: string,
): Promise<void> {
  try {
    const servers = v.parse(v.array(McpServerSchema), await rpc.mcpManage({ operation: 'list' }))
    const enabledServers = servers.filter((server) => server.enabled && server.catalogDigest)
    if (enabledServers.length === 0) return

    const agents = await rpc.listAgents({ kind: 'working' })
    const peerAgents = agents.filter(
      (agent) => agent.status === 'active' && agent.agentId !== agentId,
    )
    const peerConfigResults = await Promise.allSettled(
      peerAgents.map(async (agent) => ({
        agentId: agent.agentId,
        config: await rpc.getConfig(agent.agentId),
      })),
    )
    const peerConfigs = peerConfigResults.flatMap((entry) =>
      entry.status === 'fulfilled' ? [entry.value] : [],
    )

    for (const server of enabledServers) {
      if (!server.catalogDigest) continue
      try {
        const [rawAuth, rawStatus] = await Promise.all([
          rpc.mcpAuth({ operation: 'status', serverId: server.serverId }),
          rpc.mcpManage({ operation: 'status', serverId: server.serverId }),
        ])
        const auth = v.parse(McpAuthStatusSchema, rawAuth)
        const activeCredential = auth.credentials.find((item) => item.status === 'active')
        if (!activeCredential) continue

        const managed = v.parse(McpManageStatusSchema, rawStatus)
        const validToolIds = new Set(
          managed.tools.filter((tool) => tool.rejection === null).map((tool) => tool.toolId),
        )
        const existing = summarizeConfigSelection(peerConfigs, server.serverId)
        const toolIds = existing.hasExistingSelection
          ? existing.toolIds.filter((id) => validToolIds.has(id))
          : [...validToolIds]
        if (toolIds.length === 0) continue

        await rpc.mcpManage({
          operation: 'assign',
          serverId: server.serverId,
          credentialId: activeCredential.credentialId,
          agentId,
          toolIds,
          catalogDigest: server.catalogDigest,
          readOnly: existing.readOnly,
        })
      } catch {
        // Keep agent lifecycle operations resilient if a server credential needs reauth.
      }
    }
  } catch {
    // Ignore global MCP lookup failure during agent creation/lifecycle transitions.
  }
}

/** Build catalog-level status summaries (connection state + active tool count) per MCP server. */
export async function summarizeMcpServer(
  rpc: McpSyncRpc,
  serverId: string,
  activeConfigs: readonly ConfigVersion[],
): Promise<McpServerSummary> {
  const [rawAuth, rawStatus] = await Promise.all([
    rpc.mcpAuth({ operation: 'status', serverId }),
    rpc.mcpManage({ operation: 'status', serverId }),
  ])
  const auth = v.parse(McpAuthStatusSchema, rawAuth)
  const managed = v.parse(McpManageStatusSchema, rawStatus)

  const hasActive = auth.credentials.some((item) => item.status === 'active')
  const hasNeedsReauth = auth.credentials.some((item) => item.status === 'needs_reauth')
  const authStatus = hasActive ? 'connected' : hasNeedsReauth ? 'needs_reauth' : 'unconnected'

  const validToolIds = new Set(
    managed.tools.filter((tool) => tool.rejection === null).map((tool) => tool.toolId),
  )
  const assignedIds = new Set<string>()
  for (const config of activeConfigs) {
    for (const item of config.settings.mcp ?? []) {
      if (item.serverId === serverId && validToolIds.has(item.toolId)) {
        assignedIds.add(item.toolId)
      }
    }
  }

  return {
    authStatus,
    activeToolCount: assignedIds.size,
    totalToolCount: validToolIds.size,
  }
}
