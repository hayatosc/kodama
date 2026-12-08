/** Working-agent MCP registry construction and guarded, bounded execution service. @module */
import { defineExtension, LiveDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { Harness } from '@earendil-works/pi-durable'
import type { LocalDb } from '../../agent/local-db/local.ts'
import { recordNotification } from '../../agent/notifications.service.ts'
import {
  assertExecutionPermission,
  wrapToolWithPermissions,
} from '../../agent/permissions.service.ts'
import type { PermissionDeps } from '../../agent/permissions.service.ts'
import { currentRunInputs, operatorInput } from '../../agent/runtime/inputs.ts'
import { assertAllowed } from '../../agent/runtime/restrictions.ts'
import type { ReadToolSettings, Refusal } from '../../agent/runtime/restrictions.ts'
import type { ManagementDb } from '../../control-plane/db.ts'
import type { AgentSettings, McpToolSelection } from '../../protocol.ts'
import { authorizeMcp, markMcpAuthenticationFailure } from '../authorization/refresh.service.ts'
import { closeMcpSession, mcpRequest, openMcpSession } from '../connection/transport.ts'
import type { McpAuthorization } from '../connection/transport.ts'
import { guardMcpSelection, mcpDefinition } from '../registration/catalog.service.ts'
import { markMcpStale, mcpCatalogNotices } from '../registration/notifications.service.ts'
import { beginMcpCall, finishMcpCall, mcpRecoveryEpoch, pruneMcpCalls } from './calls.service.ts'
import { createMcpTool, validateMcpResult } from './tool.ts'
import type { McpCall } from './tool.ts'

/** Approval pins the external account and destination as well as the tool definition. */
export function mcpApprovalBinding(tool: McpToolSelection): string {
  return JSON.stringify([tool.serverId, tool.serverRevision, tool.credentialId, tool.digest])
}

/** Build an immutable extension from the applied version, without contacting any MCP server. */
export async function mcpExtension(
  db: ManagementDb,
  settings: AgentSettings | undefined,
  call: McpCall,
  permissions?: PermissionDeps,
) {
  const tools = await Promise.all(
    (settings?.mcp ?? [])
      .filter((tool) => settings?.tools.includes(tool.modelName))
      .map(async (selected) => {
        const tool = createMcpTool(selected, await mcpDefinition(db, selected.digest), call)
        return permissions
          ? wrapToolWithPermissions(tool, {
              ...permissions,
              toolDigest: mcpApprovalBinding(selected),
            })
          : tool
      }),
  )
  return defineExtension({
    name: 'kodama-mcp',
    tools,
  })
}

/** One closure per object holds its two-call concurrency bound, not credentials or persistent sessions. */
export function createMcpCall(
  db: ManagementDb,
  kek: string,
  agentId: string,
  local: Promise<LocalDb>,
  harness: () => Promise<Harness>,
  settings: ReadToolSettings,
  refusal: Refusal,
): McpCall {
  let active = 0
  return async (selected, args, api, context) => {
    const store = await local
    if (active >= 2) throw new Error('mcp_concurrency_limit')
    active++
    let started = false
    const callId = String(api.taskId)
    const notify = async (stale: boolean) => {
      try {
        if (stale) await markMcpStale(db, selected.serverId, selected.serverRevision)
        for (const notice of await mcpCatalogNotices(db, agentId, selected.serverId))
          recordNotification(store, notice, Date.now())
      } catch {
        console.error('Recording MCP catalog notifications failed')
      }
    }
    try {
      const live = await (await harness()).snapshot(LiveDoc, ROOT_CONVERSATION_ID, context)
      if (!live?.run) throw new Error('mcp_execution_changed')
      const inputs = await currentRunInputs(await harness(), context)
      const operatorEntry =
        inputs?.length && inputs.every((entry) => operatorInput(entry)) ? inputs.at(-1) : undefined
      const signal = AbortSignal.any([
        ...(context.abortSignal ? [context.abortSignal] : []),
        AbortSignal.timeout(30_000),
      ])
      const check = async () => {
        assertAllowed(refusal)
        signal.throwIfAborted()
        const target = await guardMcpSelection(db, agentId, selected)
        assertExecutionPermission(target.desiredSettings, selected.modelName)
        assertAllowed(refusal)
        signal.throwIfAborted()
        const applied = await settings()
        const pinned = applied?.mcp?.find((tool) => tool.toolId === selected.toolId)
        if (
          !pinned ||
          pinned.digest !== selected.digest ||
          pinned.credentialId !== selected.credentialId ||
          !applied?.tools.includes(selected.modelName) ||
          applied.toolPolicy?.[selected.modelName] === 'deny'
        )
          throw new Error('mcp_tool_disabled')
        return target
      }
      const target = await check()
      const runId = mcpRecoveryEpoch(store, operatorEntry ? String(operatorEntry.id) : undefined)
      const authorize: McpAuthorization = async (sendSignal, purpose) => {
        const current = await check()
        if (current.endpoint !== target.endpoint) throw new Error('mcp_auth_binding_changed')
        const token = await authorizeMcp(
          db,
          kek,
          selected.serverId,
          selected.credentialId,
          target.endpoint,
          sendSignal,
          purpose,
          agentId,
        )
        // A refresh can yield; check again immediately before transport sends the token.
        await check()
        return {
          ...token,
          onAuthenticationFailure: (failure: string, revision: number) =>
            markMcpAuthenticationFailure(
              db,
              selected.serverId,
              selected.credentialId,
              failure,
              revision,
            ),
        }
      }
      pruneMcpCalls(store, runId)
      beginMcpCall(store, callId, runId, selected.toolId)
      started = true
      const session = await openMcpSession(target.endpoint, authorize, signal)
      try {
        const result = await mcpRequest(
          session,
          'tools/call',
          { name: target.remoteName, arguments: args },
          authorize,
          signal,
        )
        const checked = validateMcpResult(await mcpDefinition(db, selected.digest), result)
        finishMcpCall(store, callId, checked.isError === true ? 'mcp_remote_tool_error' : undefined)
        return result
      } finally {
        if (session.stale) await notify(true)
        await closeMcpSession(session, authorize)
      }
    } catch (error) {
      const failure =
        error instanceof Error && /^mcp_[a-z_]+$/u.test(error.message)
          ? error.message
          : 'mcp_interrupted'
      if (started) {
        finishMcpCall(store, callId, failure)
      }
      await notify(false)
      throw new Error(failure)
    } finally {
      active--
    }
  }
}
