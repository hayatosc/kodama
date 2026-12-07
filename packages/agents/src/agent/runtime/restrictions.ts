/**
 * Restrictions that stop an agent's next external call without waiting for idle: the state the
 * object holds, checked before every model request, tool call, and message to another agent.
 *
 * @see docs/agents.md — Restrictions
 *
 * @module
 */
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import type { AssistantMessage } from '@earendil-works/pi-ai'
import type { Models } from '@earendil-works/pi-ai'
import { defineExtension, hook, ToolTask } from '@earendil-works/pi-durable'
import type { Extension } from '@earendil-works/pi-durable'
import { isRegisteredTool } from '../../tools/index.ts'
import { CALLING_STATUSES } from '../../control-plane/lifecycle.ts'
import type { AgentSettings, AgentStatus } from '../../protocol.ts'

/** The storage key of the object's copy of its registry state. */
export const STATUS_KEY = 'kodama:status'

/** Whether `status` is a deleted agent's, which never changes back. */
export function isRemovedStatus(status: AgentStatus | undefined): boolean {
  return status === 'deleting' || status === 'deleted'
}

/** Why the object may not make an external call now, or `undefined` when it may. */
export type Refusal = () => string | undefined

/**
 * The refusal from the object's copy of its state; with no copy yet, calls are allowed. Reads the
 * synchronous key-value API, so it costs no round trip on each call.
 */
export function statusRefusal(storage: DurableObjectStorage): Refusal {
  return () => {
    const status = storage.kv.get<AgentStatus>(STATUS_KEY)
    if (status === undefined || CALLING_STATUSES.includes(status)) return undefined
    return `agent_restricted: external calls are stopped while the agent is ${status}`
  }
}

/** The first refusal of `refusals`; later issues add credential and permission checks here. */
export function anyRefusal(...refusals: readonly Refusal[]): Refusal {
  return () => {
    for (const refusal of refusals) {
      const reason = refusal()
      if (reason !== undefined) return reason
    }
    return undefined
  }
}

/**
 * @throws {@link Error} With the reason, when `refusal` refuses.
 */
export function assertAllowed(refusal: Refusal): void {
  const reason = refusal()
  if (reason !== undefined) throw new Error(reason)
}

/** A failed response that Pi does not retry, so the turn settles as `unanswered`. */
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

/**
 * `models` with every model request checked against `refusal` first; a refused request fails
 * without reaching the provider.
 */
export function guardedModels(models: Models, refusal: Refusal): Models {
  const guarded: Models = Object.create(models)
  guarded.streamSimple = (model, context, options) => {
    const reason = refusal()
    if (reason === undefined) return models.streamSimple(model, context, options)
    return refusedResponse(model.provider, model.api, model.id, reason)
  }
  return guarded
}

/** The current tool settings, including any pending restrictions. */
export type ReadToolSettings = () => Promise<AgentSettings | undefined>

/** Common refusal at the tool hook and the execution boundary (which can run later). */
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
  if (name === 'remember' && settings?.memoryPolicy.remember === false)
    return "remember is disabled by the agent's memory policy"
  return undefined
}

/** Refuse a tool call without starting execution when lifecycle or tool permissions prohibit it. */
export function toolGuardExtension(
  refusal: Refusal,
  settings: ReadToolSettings,
  kind: 'working' | 'dedicated',
): Extension {
  return defineExtension({
    name: 'kodama-restrictions',
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call) => {
          const reason = refusal() ?? toolRefusal(await settings(), call.name, kind)
          return reason ? { block: reason } : undefined
        },
      }),
    ],
  })
}
