import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import type { AssistantMessage } from '@earendil-works/pi-ai'
import type { Models } from '@earendil-works/pi-ai'
import { defineExtension, hook, ToolTask } from '@earendil-works/pi-durable'
import type { Extension } from '@earendil-works/pi-durable'
import { isRegisteredTool } from '../../tools/index.ts'
import { CALLING_STATUSES } from '../../control-plane/lifecycle-rules.ts'
import type { AgentSettings, AgentStatus } from '../../protocol.ts'

export const STATUS_KEY = 'kodama:status'

export function isRemovedStatus(status: AgentStatus | undefined): boolean {
  return status === 'deleting' || status === 'deleted'
}

export type Refusal = () => string | undefined

export function statusRefusal(storage: DurableObjectStorage): Refusal {
  return () => {
    const status = storage.kv.get<AgentStatus>(STATUS_KEY)
    if (status === undefined || CALLING_STATUSES.includes(status)) return undefined
    return `agent_restricted: external calls are stopped while the agent is ${status}`
  }
}

export function anyRefusal(...refusals: readonly Refusal[]): Refusal {
  return () => {
    for (const refusal of refusals) {
      const reason = refusal()
      if (reason !== undefined) return reason
    }
    return undefined
  }
}

export function assertAllowed(refusal: Refusal): void {
  const reason = refusal()
  if (reason !== undefined) throw new Error(reason)
}

function refusedResponse(provider: string, api: string, model: string, reason: string) {
  const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
  const message: AssistantMessage = {
    role: 'assistant',
    content: [],
    api,
    provider,
    model,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: zero },
    stopReason: 'error',
    errorMessage: reason,
    timestamp: Date.now(),
  }
  const stream = createAssistantMessageEventStream()
  stream.push({ type: 'error', reason: 'error', error: message })
  stream.end(message)
  return stream
}

export function guardedModels(models: Models, refusal: Refusal): Models {
  const guarded: Models = Object.create(models)
  guarded.streamSimple = (model, context, options) => {
    const reason = refusal()
    if (reason === undefined) return models.streamSimple(model, context, options)
    return refusedResponse(model.provider, model.api, model.id, reason)
  }
  return guarded
}

export type ReadToolSettings = () => Promise<AgentSettings | undefined>

/** Whether a tool may act without a call of its own, such as through code that is already running. */
export function allowedWithoutApproval(settings: AgentSettings | undefined, name: string): boolean {
  return (
    settings?.toolPolicy?.[name] !== 'ask' && toolRefusal(settings, name, 'working') === undefined
  )
}

export function toolRefusal(
  settings: AgentSettings | undefined,
  name: string,
  kind: 'working' | 'dedicated',
): string | undefined {
  if ((isRegisteredTool(name) || name.startsWith('mcp_')) && !settings?.tools.includes(name))
    return 'tool_disabled'
  const policy = settings?.toolPolicy?.[name] ?? 'allow'
  if (policy === 'deny' || (kind === 'dedicated' && policy !== 'allow'))
    return `tool ${name} is denied by the agent's tool policy`
  // A new listing tool must not bypass a restricted lookup tool.
  const lookup =
    name === 'memory_list' ? 'memory_search' : name === 'list_skills' ? 'skill_read' : undefined
  if (lookup) {
    const required = settings?.toolPolicy?.[lookup]
    if (required === 'deny' || (required === 'ask' && policy !== 'ask'))
      return `tool ${name} requires ${lookup} access`
  }
  if (
    (name === 'remember' || name === 'memory_job_status') &&
    settings?.memoryPolicy.remember === false
  )
    return "remember is disabled by the agent's memory policy"
  return undefined
}

export function toolGuardExtension(
  refusal: Refusal,
  settings: ReadToolSettings,
  kind: 'working' | 'dedicated',
  onBlocked?: (toolName: string, reason: string) => void | Promise<void>,
): Extension {
  return defineExtension({
    name: 'kodama-restrictions',
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call) => {
          const reason = refusal() ?? toolRefusal(await settings(), call.name, kind)
          if (reason) await onBlocked?.(call.name, reason)
          return reason ? { block: reason } : undefined
        },
      }),
    ],
  })
}
