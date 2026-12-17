/**
 * Thin UI server helpers forwarding fleet MCP synchronization to `AgentService.mcpManage({ operation: 'sync' })`
 * and summarizing catalog tool counts across active working agent configs.
 *
 * @module
 */

import * as v from 'valibot'
import {
  McpAuthStatusSchema,
  McpManageStatusSchema,
  McpSyncResultSchema,
  type McpServerSummary,
  type McpSyncResult,
} from '#shared/lib/mcp.js'
import type { AgentServiceRpc } from '#shared/api/agent-service.js'
import type { ConfigVersion } from '@kodama/agents/protocol'

export type McpSyncRpc = Pick<AgentServiceRpc, 'mcpManage' | 'mcpAuth'>

export interface SyncMcpServerOptions {
  serverId: string
  credentialId?: string
  transactionId?: string
  discover?: boolean
  toolIds?: readonly string[]
  readOnly?: boolean
  optIn?: boolean
}

/**
 * Synchronize one MCP server through the authoritative agents-side durable sync policy and fleet
 * assignment workflow.
 */
export async function syncMcpServerToAgents(
  rpc: Pick<AgentServiceRpc, 'mcpManage'>,
  options: SyncMcpServerOptions,
): Promise<McpSyncResult> {
  const raw = await rpc.mcpManage({
    operation: 'sync',
    serverId: options.serverId,
    ...(options.credentialId !== undefined ? { credentialId: options.credentialId } : {}),
    ...(options.transactionId !== undefined ? { transactionId: options.transactionId } : {}),
    ...(options.discover !== undefined ? { discover: options.discover } : {}),
    ...(options.toolIds !== undefined ? { toolIds: [...options.toolIds] } : {}),
    ...(options.readOnly !== undefined ? { readOnly: options.readOnly } : {}),
    ...(options.optIn !== undefined ? { optIn: options.optIn } : {}),
  })
  return v.parse(McpSyncResultSchema, raw)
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

  const validToolsById = new Map(
    managed.tools
      .filter(
        (tool) =>
          tool.rejection === null &&
          tool.present &&
          tool.serverRevision === managed.server.revision,
      )
      .map((tool) => [tool.toolId, tool]),
  )
  const assignedIds = new Set<string>()
  for (const config of activeConfigs) {
    const enabledTools = new Set(config.settings.tools)
    for (const item of config.settings.mcp ?? []) {
      const tool = validToolsById.get(item.toolId)
      if (
        item.serverId === serverId &&
        tool &&
        item.serverRevision === managed.server.revision &&
        item.digest === tool.digest &&
        enabledTools.has(item.modelName)
      ) {
        assignedIds.add(item.toolId)
      }
    }
  }

  return {
    authStatus,
    activeToolCount: assignedIds.size,
    totalToolCount: validToolsById.size,
  }
}
