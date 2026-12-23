import { defineExtension, LiveDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { Harness } from '@earendil-works/pi-durable'
import type { RecordChat } from '../../agent/local-db/chat.repository.ts'
import type { LocalDb } from '../../agent/local-db/local.ts'
import { recordNotification } from '../../agent/notifications.service.ts'
import {
  assertExecutionPermission,
  consumeMutationApproval,
  wrapToolWithPermissions,
} from '../../agent/permissions.service.ts'
import type { PermissionDeps } from '../../agent/permissions.service.ts'
import { currentRunInputs, operatorInput } from '../../agent/runtime/inputs.ts'
import { assertAllowed } from '../../agent/runtime/restrictions.ts'
import type { ReadToolSettings, Refusal } from '../../agent/runtime/restrictions.ts'
import type { ManagementDb } from '../../control-plane/db.ts'
import type { AgentSettings, McpToolSelection } from '../../protocol.ts'
import { authorizeMcp, markMcpAuthenticationFailure } from '../authorization/refresh.service.ts'
import { closeMcpSession, callMcpTool, openMcpSession } from '../connection/transport.ts'
import type { McpAuthorization } from '../connection/transport.ts'
import { isRecord } from '../../lib/record.ts'
import { findMcpPreset } from '../presets.ts'
import { guardMcpSelection, mcpDefinition, mcpServer } from '../registration/catalog.service.ts'
import { declaredMcpAccess } from '../registration/definitions.ts'
import { markMcpStale, mcpCatalogNotices } from '../registration/notifications.service.ts'
import { beginMcpCall, finishMcpCall, mcpRecoveryEpoch, pruneMcpCalls } from './calls.service.ts'
import { createMcpTool, validateMcpResult } from './tool.ts'
import type { McpCall } from './tool.ts'

export function mcpApprovalBinding(tool: McpToolSelection): string {
  return JSON.stringify([tool.serverId, tool.serverRevision, tool.credentialId, tool.digest])
}

function ordinaryFile(path: unknown): boolean {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    !path.startsWith('/') &&
    !path.includes('\\') &&
    !path.split('/').some((part) => ['.', '..', '.github', '.git'].includes(part.toLowerCase()))
  )
}

export function automaticMcpWrite(endpoint: string, definition: unknown, args: unknown): boolean {
  if (!isRecord(definition) || !isRecord(args) || typeof definition.name !== 'string') return false
  const { name, annotations } = definition
  if (
    annotations !== undefined &&
    (!isRecord(annotations) ||
      (annotations.destructiveHint !== undefined && annotations.destructiveHint !== false))
  )
    return false
  switch (findMcpPreset(endpoint)?.id) {
    case 'github':
      switch (name) {
        case 'issue_write':
          return args.method === 'create' || args.method === 'update'
        case 'create_or_update_file':
          return (
            (args.allow_symlink_write === undefined || args.allow_symlink_write === false) &&
            ordinaryFile(args.path)
          )
        case 'push_files':
          return (
            Array.isArray(args.files) &&
            args.files.length > 0 &&
            args.files.every((file) => isRecord(file) && ordinaryFile(file.path))
          )
        default:
          return [
            'create_issue',
            'update_issue',
            'add_issue_comment',
            'create_branch',
            'create_pull_request',
          ].includes(name)
      }
    case 'linear':
      return [
        'create_issue',
        'update_issue',
        'save_issue',
        'create_comment',
        'save_comment',
      ].includes(name)
    case 'notion':
      if (name === 'notion-create-comment') return true
      if (
        name !== 'notion-create-pages' ||
        (args.is_skill !== undefined && args.is_skill !== false)
      )
        return false
      if (args.parent === undefined) return true
      const parent = args.parent
      return (
        isRecord(parent) &&
        ['page_id', 'database_id', 'data_source_id'].some(
          (key) =>
            typeof parent[key] === 'string' &&
            Object.keys(parent).every(
              (field) => field === key || (field === 'type' && parent.type === key),
            ),
        )
      )
    case 'atlassian':
      return ['createJiraIssue', 'addCommentToJiraIssue', 'createConfluencePage'].includes(name)
    default:
      return false
  }
}

function declaresDestruction(definition: unknown): boolean {
  return (
    isRecord(definition) &&
    isRecord(definition.annotations) &&
    definition.annotations.destructiveHint === true
  )
}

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
        const definition = await mcpDefinition(db, selected.digest)
        const tool = createMcpTool(selected, definition, call)
        return permissions
          ? wrapToolWithPermissions(tool, {
              ...permissions,
              toolDigest: mcpApprovalBinding(selected),
              reusableMcpApproval: selected.readOnly === false && !declaresDestruction(definition),
              automaticMcpWrite: async (args) =>
                selected.readOnly === false &&
                automaticMcpWrite(
                  (await mcpServer(db, selected.serverId, selected.serverRevision)).endpoint,
                  definition,
                  args,
                ),
            })
          : tool
      }),
  )
  return defineExtension({
    name: 'kodama-mcp',
    tools,
  })
}

export function createMcpCall(
  db: ManagementDb,
  kek: string,
  agentId: string,
  local: Promise<LocalDb>,
  harness: () => Promise<Harness>,
  settings: ReadToolSettings,
  refusal: Refusal,
  recordChat?: RecordChat,
): McpCall {
  const active = new Map<string, Promise<void>>()
  return async (selected, definition, args, api, context) => {
    const store = await local
    // Only reads can wait for a sibling: a queued mutation could repeat a write after it commits.
    if (selected.readOnly === false && active.size >= 2) throw new Error('mcp_concurrency_limit')
    if (selected.readOnly === false && active.has(selected.toolId))
      throw new Error('mcp_retry_requires_new_operator_input')
    while (active.has(selected.toolId) || active.size >= 2) {
      context.abortSignal?.throwIfAborted()
      await (active.get(selected.toolId) ?? Promise.race(active.values()))
    }
    context.abortSignal?.throwIfAborted()
    const slot = Promise.withResolvers<void>()
    active.set(selected.toolId, slot.promise)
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
      if (
        selected.readOnly !== false &&
        findMcpPreset(target.endpoint) &&
        declaredMcpAccess(definition) !== 'read'
      )
        throw new Error('mcp_tool_disabled')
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
        const verified = await check()
        if (verified.endpoint !== target.endpoint || verified.remoteName !== target.remoteName)
          throw new Error('mcp_auth_binding_changed')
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
        const result = await callMcpTool(
          session,
          { name: target.remoteName, arguments: args },
          authorize,
          signal,
          () => {
            assertAllowed(refusal)
            consumeMutationApproval(api)
          },
        )
        try {
          recordChat?.(
            live.run.inputs,
            { message: 'chat.mcp', taskId: api.taskId },
            { role: 'mcp', name: target.remoteName, arguments: args, result },
          )
        } catch {
          console.error({ message: 'chat.mcp.record_failed', taskId: api.taskId })
        }
        const checked = validateMcpResult(definition, result)
        finishMcpCall(store, callId, checked.isError === true ? 'mcp_remote_tool_error' : undefined)
        return checked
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
      active.delete(selected.toolId)
      slot.resolve()
    }
  }
}
