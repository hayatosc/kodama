/**
 * Builders of `AgentEvent`s in the exact shapes `AgentService.subscribe` streams, for the tests
 * and the live stories. Never imported by production code.
 *
 * @module
 */

import type { AgentEvent } from '@kodama/agents/protocol'

type Entry = Extract<AgentEvent, { type: 'entry_appended' }>['entry']
type EntryId = Entry['id']
type ConversationId = Entry['conversationId']
type SubmissionRecord = Extract<AgentEvent, { type: 'submission' }>['record']
type SubmissionId = SubmissionRecord['id']
type Message = Extract<AgentEvent, { type: 'message_start' }>['message']
type AssistantMessage = Extract<Message, { role: 'assistant' }>
type Block = AssistantMessage['content'][number]
type ToolArgs = Extract<AgentEvent, { type: 'tool_execution_start' }>['args']
type Usage = AssistantMessage['usage']

/** Pi's IDs are branded numbers; any non-negative integer names one. */
function isId<T extends number>(value: number): value is T {
  return Number.isSafeInteger(value) && value >= 0
}

function id<T extends number>(value: number): T {
  if (isId<T>(value)) return value
  throw new TypeError(`Not an ID: ${value}`)
}

const conversationId = id<ConversationId>(0)

const usage: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}

/** An assistant message as a provider returns it. */
export function assistantMessage(content: Block[]): AssistantMessage {
  return {
    role: 'assistant',
    content,
    api: 'anthropic-messages',
    provider: 'anthropic',
    model: 'claude-sonnet-5-5',
    usage,
    stopReason: 'stop',
    timestamp: 0,
  }
}

/** The operator's message (`send`). */
export function userEntry(entryId: number, text: string): Entry {
  return {
    id: id<EntryId>(entryId),
    conversationId,
    kind: 'kodama.operator-message',
    model: [{ role: 'user', content: text, timestamp: 0 }],
  }
}

/** Another agent's request (`sendTo`), with its sender and hop. */
export function peerEntry(
  entryId: number,
  senderAgentId: string,
  hop: number,
  text: string,
): Entry {
  return {
    id: id<EntryId>(entryId),
    conversationId,
    kind: 'kodama.agent-message',
    model: [{ role: 'user', content: text, timestamp: 0 }],
    data: { senderAgentId, hop },
  }
}

/** A reservation's run (`schedule_task`), with its nominal time. */
export function scheduledEntry(entryId: number, taskId: string, nominalAt: number): Entry {
  return {
    id: id<EntryId>(entryId),
    conversationId,
    kind: 'kodama.scheduled-message',
    model: [{ role: 'user', content: `[Scheduled schedule ${taskId}]`, timestamp: 0 }],
    data: { taskId, nominalAt, hop: 0 },
  }
}

/** Events the agent admitted together (`ingestEvent`, a resumed approval), by their source. */
export function eventEntry(entryId: number, source: string, count = 1): Entry {
  return {
    id: id<EntryId>(entryId),
    conversationId,
    kind: 'kodama.event-message',
    model: [{ role: 'user', content: `[${source}]`, timestamp: 0 }],
    data: { source, count },
  }
}

/** A committed assistant message. */
export function assistantEntry(entryId: number, content: Block[]): Entry {
  return {
    id: id<EntryId>(entryId),
    conversationId,
    kind: 'pi.assistant',
    model: [assistantMessage(content)],
  }
}

/** An assistant entry the provider ended with an error instead of a reply. */
export function failedEntry(entryId: number, errorMessage: string): Entry {
  return {
    id: id<EntryId>(entryId),
    conversationId,
    kind: 'pi.assistant',
    model: [{ ...assistantMessage([]), stopReason: 'error', errorMessage }],
  }
}

/** A tool's result. */
export function toolResultEntry(
  entryId: number,
  toolCallId: string,
  toolName: string,
  text: string,
  options: { isError?: boolean; durationMs?: number } = {},
): Entry {
  return {
    id: id<EntryId>(entryId),
    conversationId,
    kind: 'pi.tool-result',
    model: [
      {
        role: 'toolResult',
        toolCallId,
        toolName,
        content: [{ type: 'text', text }],
        isError: options.isError ?? false,
        timestamp: 0,
        ...(options.durationMs === undefined ? {} : { durationMs: options.durationMs }),
      },
    ],
  }
}

/** A text, thinking, or tool call block of an assistant message. */
export const block = {
  text: (text: string): Block => ({ type: 'text', text }),
  thinking: (thinking: string): Block => ({ type: 'thinking', thinking }),
  toolCall: (toolCallId: string, name: string, args: ToolArgs): Block => ({
    type: 'toolCall',
    id: toolCallId,
    name,
    arguments: args,
  }),
}

/** The events, one builder each. */
export const event = {
  snapshot: (
    entries: Entry[],
    options: {
      running?: boolean
      partial?: AssistantMessage
      inbox?: number[]
      /** Calls of the current round, by call ID and tool name, still running. */
      tools?: [callId: string, name: string, status?: 'pending' | 'running'][]
    } = {},
  ): AgentEvent => ({
    type: 'snapshot',
    entries,
    ...(options.partial ? { generation: { attempt: 1, message: options.partial } } : {}),
    ...(options.running ? { run: { inputs: [] } } : {}),
    tools: (options.tools ?? []).map(([callId, name, status = 'running']) => ({
      callId,
      name,
      status,
    })),
    nestedTools: [],
    compactions: [],
    inbox: (options.inbox ?? []).map((value) => ({
      id: id<SubmissionId>(value),
      mode: 'followUp',
    })),
    agent: {},
    usage: { models: {}, tools: {} },
  }),
  runStart: (...inputs: number[]): AgentEvent => ({
    type: 'run_start',
    inputs: inputs.map((value) => id<SubmissionId>(value)),
  }),
  runEnd: (...inputs: number[]): AgentEvent => ({
    type: 'run_end',
    inputs: inputs.map((value) => id<SubmissionId>(value)),
  }),
  messageStart: (): AgentEvent => ({ type: 'message_start', message: assistantMessage([]) }),
  thinking: (delta: string): AgentEvent => ({
    type: 'message_update',
    usage,
    changes: [{ type: 'thinking_delta', contentIndex: 0, delta }],
  }),
  text: (delta: string): AgentEvent => ({
    type: 'message_update',
    usage,
    changes: [{ type: 'text_delta', contentIndex: 1, delta }],
  }),
  messageEnd: (entry: Entry): AgentEvent => ({ type: 'message_end', entry }),
  entry: (entry: Entry): AgentEvent => ({ type: 'entry_appended', entry }),
  toolStart: (toolCallId: string, toolName: string, args: ToolArgs): AgentEvent => ({
    type: 'tool_execution_start',
    toolCallId,
    toolName,
    args,
  }),
  toolEnd: (toolCallId: string, toolName: string, entry?: Entry): AgentEvent => ({
    type: 'tool_execution_end',
    toolCallId,
    toolName,
    ...(entry === undefined ? {} : { entry }),
  }),
  inbox: (...items: number[]): AgentEvent => ({
    type: 'inbox_update',
    items: items.map((value) => ({ id: id<SubmissionId>(value), mode: 'followUp' })),
  }),
  queued: (submission: number, mode: 'followUp' | 'steer' | 'write') => ({
    id: id<SubmissionId>(submission),
    mode,
  }),
  done: (submission: number, entry: number, answer: number): AgentEvent => ({
    type: 'submission',
    record: {
      id: id<SubmissionId>(submission),
      conversationId,
      type: 'input',
      status: 'done',
      entry: id<EntryId>(entry),
      answer: id<EntryId>(answer),
    },
  }),
  unanswered: (submission: number, reason: string): AgentEvent => ({
    type: 'submission',
    record: {
      id: id<SubmissionId>(submission),
      conversationId,
      type: 'input',
      status: 'unanswered',
      reason,
    },
  }),
}
