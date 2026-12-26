import type { AttachmentRef } from '@kodama/agents/events'
import type { AgentEvent } from '@kodama/agents/protocol'

type Entry = Extract<AgentEvent, { type: 'entry_appended' }>['entry']
type EntryId = Entry['id']
type CompactionId = Extract<AgentEvent, { type: 'compaction_start' }>['taskId']
type ConversationId = Entry['conversationId']
type SubmissionRecord = Extract<AgentEvent, { type: 'submission' }>['record']
type SubmissionId = SubmissionRecord['id']
type Message = Extract<AgentEvent, { type: 'message_start' }>['message']
type AssistantMessage = Extract<Message, { role: 'assistant' }>
type Block = AssistantMessage['content'][number]
type ToolArgs = Extract<AgentEvent, { type: 'tool_execution_start' }>['args']
type Usage = AssistantMessage['usage']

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

export function userEntry(
  entryId: number,
  text: string,
  timestamp = 0,
  attachments?: AttachmentRef[],
): Entry {
  const content = attachments
    ? [{ type: 'text' as const, text, kodamaAttachments: attachments }]
    : text
  return {
    id: id<EntryId>(entryId),
    conversationId,
    kind: 'kodama.operator-message',
    model: [{ role: 'user', content, timestamp }],
  }
}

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

export function scheduledEntry(entryId: number, taskId: string, nominalAt: number): Entry {
  return {
    id: id<EntryId>(entryId),
    conversationId,
    kind: 'kodama.scheduled-message',
    model: [{ role: 'user', content: `[Scheduled schedule ${taskId}]`, timestamp: 0 }],
    data: { taskId, nominalAt, hop: 0 },
  }
}

export function eventEntry(entryId: number, source: string, count = 1): Entry {
  return {
    id: id<EntryId>(entryId),
    conversationId,
    kind: 'kodama.event-message',
    model: [{ role: 'user', content: `[${source}]`, timestamp: 0 }],
    data: { source, count },
  }
}

export function assistantEntry(entryId: number, content: Block[]): Entry {
  return {
    id: id<EntryId>(entryId),
    conversationId,
    kind: 'pi.assistant',
    model: [assistantMessage(content)],
  }
}

export function failedEntry(entryId: number, errorMessage: string): Entry {
  return {
    id: id<EntryId>(entryId),
    conversationId,
    kind: 'pi.assistant',
    model: [{ ...assistantMessage([]), stopReason: 'error', errorMessage }],
  }
}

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

export const event = {
  snapshot: (
    entries: Entry[],
    options: {
      before?: number
      running?: boolean
      partial?: AssistantMessage
      inbox?: number[]
      tools?: [callId: string, name: string, status?: 'pending' | 'running'][]
    } = {},
  ): AgentEvent => ({
    type: 'snapshot',
    entries,
    ...(options.before === undefined ? {} : { before: id<EntryId>(options.before) }),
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
  compactionStart: (taskId: number, blocking: boolean): AgentEvent => ({
    type: 'compaction_start',
    taskId: id<CompactionId>(taskId),
    reason: 'threshold',
    blocking,
  }),
  compactionEnd: (taskId: number): AgentEvent => ({
    type: 'compaction_end',
    taskId: id<CompactionId>(taskId),
    reason: 'threshold',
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
  unanswered: (
    submission: number,
    reason: string,
    entry?: number,
    detail?: string,
  ): AgentEvent => ({
    type: 'submission',
    record: {
      id: id<SubmissionId>(submission),
      conversationId,
      type: 'input',
      status: 'unanswered',
      ...(entry === undefined ? {} : { entry: id<EntryId>(entry) }),
      reason,
      ...(detail === undefined ? {} : { detail }),
    },
  }),
}
