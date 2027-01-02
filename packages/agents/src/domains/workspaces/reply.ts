import type { Context, Tool, ToolCall, ToolResultMessage } from '@earendil-works/pi-ai'
import { managementDb } from '../registry/db.ts'
import { findAgentById } from '../registry/registry-db.ts'
import { admitAgent } from '../registry/registry.ts'
import { workspaceObjectName } from '../../protocol/object-names.ts'
import { errorText } from '../../shared/errors.ts'
import { memoryDb } from '../memory/store/db.ts'
import { renderAlwaysLoaded } from '../memory/working/always-loaded.ts'
import { appliedSettings, toolSettings } from '../agent/runtime/config-apply.ts'
import { assertAllowed } from '../agent/runtime/guard.ts'
import type { WorkspaceReplyRequest, WorkspaceReplyResponse } from './types.ts'
import type { WorkspaceReplyDeps } from './reply-deps.ts'
import { systemPromptFor, transcriptMessages } from './reply-prompt.ts'
import {
  executeShortReplyTool,
  memorySearchToolDefinition,
  shortReplyToolAllowed,
  skillReadToolDefinition,
} from './reply-tools.ts'
import { completeReply, replyModels } from './reply-model.ts'

export type { WorkspaceReplyDeps } from './reply-deps.ts'

const MAX_TOOL_STEPS = 4
const MAX_TOOL_CALLS_PER_STEP = 4

export async function runWorkspaceReply(
  deps: WorkspaceReplyDeps,
  request: WorkspaceReplyRequest,
  signal: AbortSignal,
  onDelta?: (delta: string) => Promise<void> | void,
  onReset?: () => Promise<void> | void,
): Promise<WorkspaceReplyResponse> {
  const db = managementDb(deps.env.MANAGEMENT_DB)
  const agentId = deps.agentId()
  await admitAgent(db, agentId, 'chat')
  assertAllowed(deps.refusal)
  const row = await findAgentById(db, agentId)
  if (row === undefined) throw new TypeError(`Unknown agent: ${agentId}`)
  const applied = await appliedSettings(deps.storage)
  if (applied === undefined) throw new Error('agent_settings_unavailable')
  const settings = toolSettings(deps.storage) ?? applied
  const initialSharedSpaces = [...settings.sharedSpaces]
  const local = await deps.local()
  // A usage write failure leaves the model stream open, so it has to end the reply itself.
  const storage = new AbortController()
  const storageFailed = Promise.withResolvers<never>()
  storageFailed.promise.catch(() => undefined)
  const models = replyModels(deps, local, agentId, request.actorKind, () => {
    const failure = new Error('Agent usage storage failed')
    storageFailed.reject(failure)
    storage.abort(failure)
  })
  const replySignal = AbortSignal.any([signal, storage.signal])
  const model = models.getModel(settings.model.provider, settings.model.modelId)
  if (model === undefined) {
    throw new TypeError(`Unknown model: ${settings.model.provider}/${settings.model.modelId}`)
  }
  const workspace = deps.env.AGENTS.getByName(workspaceObjectName(request.workspaceId))
  if (!(await workspace.workspaceTurnEligible(request.turnId, agentId))) {
    return { text: '', stopReason: 'aborted' }
  }
  const memory = await renderAlwaysLoaded(
    memoryDb(deps.env.MEMORY_DB),
    agentId,
    settings.sharedSpaces,
    request.workspaceId,
  )
  const memorySearchAllowed = shortReplyToolAllowed(settings, 'memory_search')
  const skillReadAllowed = shortReplyToolAllowed(settings, 'skill_read')
  const tools: Tool[] = []
  if (memorySearchAllowed) tools.push(memorySearchToolDefinition())
  if (skillReadAllowed) tools.push(skillReadToolDefinition())
  const systemPrompt = systemPromptFor(
    settings,
    row.displayName,
    request,
    memory.text,
    memory.skills,
    skillReadAllowed,
    tools.length > 0,
  )
  const context: Context = {
    systemPrompt,
    messages: transcriptMessages(model, request.messages, request.optional === true),
    ...(tools.length > 0 ? { tools } : {}),
  }
  for (let step = 0; step < MAX_TOOL_STEPS; step++) {
    if (signal.aborted) return { text: '', stopReason: 'aborted' }
    assertAllowed(deps.refusal)
    if (!(await workspace.workspaceTurnEligible(request.turnId, agentId))) {
      return { text: '', stopReason: 'aborted' }
    }
    const latestSettings = toolSettings(deps.storage) ?? settings
    if (initialSharedSpaces.some((space) => !latestSettings.sharedSpaces.includes(space))) {
      return { text: '', stopReason: 'aborted' }
    }
    const response = await completeReply(
      models,
      model,
      context,
      replySignal,
      storageFailed.promise,
      onDelta,
    )
    if (response.stopReason === 'error' || response.stopReason === 'aborted') {
      return {
        text: '',
        stopReason: response.stopReason,
        ...(response.errorMessage === undefined ? {} : { errorMessage: response.errorMessage }),
      }
    }
    const toolCalls = response.content.filter((part): part is ToolCall => part.type === 'toolCall')
    if (toolCalls.length === 0) {
      const text = response.content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('\n')
        .trim()
      return { text, stopReason: response.stopReason }
    }
    await onReset?.()
    context.messages.push(response)
    const allowed = toolCalls.slice(0, MAX_TOOL_CALLS_PER_STEP)
    const overflow = toolCalls.slice(MAX_TOOL_CALLS_PER_STEP)
    let turnInactive = false
    for (const call of allowed) {
      let output: string
      let isError = false
      try {
        output = await executeShortReplyTool(
          deps,
          settings,
          agentId,
          request.workspaceId,
          request.turnId,
          call,
        )
      } catch (error) {
        if (error instanceof Error && error.message === 'workspace_turn_inactive') {
          turnInactive = true
          break
        }
        output = errorText(error)
        isError = true
      }
      const result: ToolResultMessage = {
        role: 'toolResult',
        toolCallId: call.id,
        toolName: call.name,
        content: [{ type: 'text', text: output }],
        isError,
        timestamp: Date.now(),
      }
      context.messages.push(result)
    }
    if (turnInactive) return { text: '', stopReason: 'aborted' }
    for (const call of overflow) {
      const result: ToolResultMessage = {
        role: 'toolResult',
        toolCallId: call.id,
        toolName: call.name,
        content: [{ type: 'text', text: 'tool_call_limit_exceeded' }],
        isError: true,
        timestamp: Date.now(),
      }
      context.messages.push(result)
    }
  }
  return { text: '', stopReason: 'error', errorMessage: 'workspace_tool_loop_exceeded' }
}
