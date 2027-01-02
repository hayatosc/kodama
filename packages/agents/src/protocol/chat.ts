import type { JsonValue } from '@earendil-works/chord/json'
import type { AssistantMessage, Message, Usage } from '@earendil-works/pi-ai'
import type {
  CompactionReason,
  EntryId,
  EntryRecord,
  JsonObject,
  NestedToolSlot,
  SubmissionId,
  SubmissionRecord,
  TaskId,
  UsageState,
} from '@earendil-works/pi-durable'
import type { AttachmentRef } from './attachments.ts'
import type { HandoffRewrite } from './handoffs.ts'
import type { DeferredCallView, SessionMode } from './inbox.ts'

export const MESSAGE_CONTENT_MAX_LENGTH = 16_000

export type AgentToolSlot = {
  callId: string
  name: string
  status: 'pending' | 'running' | 'done'
  output?: string
  details?: JsonValue
  diagnostics?: readonly { severity: 'info' | 'warn' | 'error'; message: string }[]
  entry?: EntryId
  taskId?: TaskId
  unoffered?: true
}
export type AgentNestedToolSlot = NestedToolSlot

export type AgentMessageChange =
  | {
      type: 'text_start' | 'thinking_start' | 'toolcall_start'
      contentIndex: number
      block: AssistantMessage['content'][number]
    }
  | { type: 'text_delta' | 'thinking_delta'; contentIndex: number; delta: string }
  | {
      type: 'toolcall_delta'
      contentIndex: number
      path: readonly (string | number)[]
      delta: string
    }
  | { type: 'block'; contentIndex: number; block: AssistantMessage['content'][number] }
  | { type: 'message'; message: AssistantMessage }

export type AgentCompactionStatus = {
  taskId: TaskId
  reason: CompactionReason
  blocking: boolean
  attempt?: number
}

export type AgentCompactionFailure = {
  taskId: TaskId
  reason: CompactionReason
  error: string
}

export type HistoryPage = {
  entries: readonly EntryRecord[]
  /** The conversation has entries before `entries`. */
  earlier?: true
}

export interface HistoryQuery {
  before: number
  limit?: number
}

export type SnapshotEvent = {
  type: 'snapshot'
  entries: readonly EntryRecord[]
  /** The entry just before `entries`; `earlierHistory()` returns it and those before it. */
  before?: EntryId
  run?: { inputs: readonly SubmissionId[] }
  generation?: {
    attempt: number
    message?: AssistantMessage
    retry?: { at: number; error: string }
    deferred?: { pollAt: number }
  }
  tools: readonly AgentToolSlot[]
  nestedTools: readonly AgentNestedToolSlot[]
  compactions: readonly AgentCompactionStatus[]
  compactionFailure?: AgentCompactionFailure
  inbox: readonly { id: SubmissionId; mode: 'steer' | 'followUp' | 'write' }[]
  agent: JsonObject
  usage: UsageState
}

export type ToolEventCall = {
  toolCallId: string
  toolName: string
  taskId?: TaskId
  parentToolCallId?: string
  parentTaskId?: TaskId
}

export type AgentEvent =
  | SnapshotEvent
  | { type: 'run_start'; inputs: readonly SubmissionId[] }
  | { type: 'run_end'; inputs: readonly SubmissionId[] }
  | { type: 'turn_start' }
  | { type: 'turn_end' }
  | { type: 'message_start'; message: Message }
  | { type: 'message_update'; usage: Usage; changes: readonly AgentMessageChange[] }
  | { type: 'message_end'; entry: EntryRecord }
  | ({ type: 'tool_execution_start'; args: JsonObject } & ToolEventCall)
  | ({
      type: 'tool_execution_update'
      output?: { trimStart?: number; append?: string } | { set: string }
      details?: JsonValue
      diagnostics?: readonly { severity: 'info' | 'warn' | 'error'; message: string }[]
    } & ToolEventCall)
  | ({
      type: 'tool_execution_end'
      entry?: EntryRecord
      result?: JsonObject
    } & ToolEventCall)
  | {
      type: 'inbox_update'
      items: readonly { id: SubmissionId; mode: 'steer' | 'followUp' | 'write' }[]
    }
  | { type: 'submission'; record: SubmissionRecord }
  | { type: 'auto_retry_start'; attempt: number; at: number; errorMessage: string }
  | { type: 'auto_retry_end'; attempt: number }
  | { type: 'deferred_poll'; pollAt: number }
  | { type: 'entry_appended'; entry: EntryRecord }
  | { type: 'agent_changed'; agent: JsonObject }
  | { type: 'usage_changed'; usage: UsageState }
  | { type: 'task_failed'; taskId: TaskId; kind: string; message: string }
  | {
      type: 'compaction_start'
      taskId: TaskId
      reason: CompactionReason
      blocking: boolean
    }
  | {
      type: 'compaction_end'
      taskId: TaskId
      reason: CompactionReason
      error?: string
    }

export type AgentSendEvent =
  | AgentEvent
  | { type: 'accepted'; requestId: string; submissionId: SubmissionId }

export type { EntryId } from '@earendil-works/pi-durable'

export interface SendMessageRequest {
  requestId: string
  handoffRewrite?: HandoffRewrite
  content: string
  attachmentIds?: string[]
  expectedVersion?: number
  sessionMode?: SessionMode
  whenBusy?: 'followUp' | 'steer' | 'interrupt'
}

export interface AgentOrigin {
  senderAgentId: string
  hop: number
  /** Zero-based follow-up depth; null for ordinary requests, absent for legacy senders. */
  scheduledHop?: number | null
}

export interface SendMessageResponse {
  sessionReset?: boolean
  agentId: string
  requestId: string
  submissionId: number
}

export interface AgentSnapshotResponse {
  agentId: string
  snapshot: AgentSnapshot
}

export interface SubmissionResponse {
  agentId: string
  submission: SubmissionStatus
}

export type SearchActionCounts = Record<'search' | 'open_page' | 'find_in_page', number>

/** Metadata only: no prompt, tool arguments, result text or provider diagnostics. */
export type ChatStep =
  | {
      message: 'chat.admitted'
      actorKind?: 'user' | 'agent' | 'system'
      replay: boolean
      durationMs: number
    }
  | {
      message: 'chat.settled'
      status: 'done' | 'unanswered'
      inputEntryId?: number
      answerEntryId?: number
      reason?: 'model_error' | 'aborted' | 'other'
    }
  | { message: 'chat.model.started'; usageSeq: number; provider: string; model: string }
  | {
      message: 'chat.model.finished'
      usageSeq: number
      provider: string
      model: string
      stopReason: string
      durationMs: number
      inputTokens: number
      outputTokens: number
      toolCalls: number
    }
  | { message: 'chat.mcp'; taskId: number }
  | {
      message: 'chat.tool'
      tool: string
      taskId?: number
      entryId: number
      durationMs?: number
      error?: string
    }
  | {
      message: 'chat.deferred'
      tool: string
      taskId: number
      approvalId: string
      state?: DeferredCallView['state'] | 'unknown'
    }
  | {
      message: 'chat.web'
      taskId?: number
      tool: 'web_search' | 'web_fetch'
      route?: 'native' | 'keyless' | 'page'
      credentialKind?: 'oauth_subscription' | 'api_key'
      admitted: boolean
      sourceCount?: number
      outcome: string
      durationMs: number
      provider?: string
      /** Model id that ran native search, when one was chosen. */
      model?: string
      api?: string
      stage?: string
      status?: number
      contentType?: string
      declaredBytes?: number | null
      receivedBytes?: number
      headersMs?: number
      events?: number
      actions?: SearchActionCounts
      reason?: string
    }

/** Frozen at observation time, not when a later Worker archives the batch. */
export interface ChatVersion {
  workerVersion: string
  commit: string | null
  piDurable: string
  configVersion: number
  pendingConfigVersion?: number
}

/** One agent's bounded timeline. Shared turns appear once, even with multiple inputs. */
export interface ChatDiagnostics {
  agentId: string
  truncated: boolean
  failureCounts: Record<string, number>
  submissions: {
    submissionId: number
    status: SubmissionRecord['status'] | 'unknown'
    reason?: 'model_error' | 'aborted' | 'other'
    inputEntryId?: number
    answerEntryId?: number
    failureSeqs: number[]
    pendingApprovals: number
    eventSeqs: number[]
  }[]
  events: (ChatStep & {
    seq: number
    at: number
    submissionIds: readonly number[]
    version: ChatVersion
  })[]
}

export interface AgentMessage {
  entryId: number
  attachments?: AttachmentRef[]
  role: 'user' | 'assistant'
  text: string
}

export interface AgentSnapshot {
  messages: AgentMessage[]
  busy: boolean
}

export type SubmissionStatus = { id: number; requestId: string } & (
  | { status: Exclude<SubmissionRecord['status'], 'unanswered' | 'done'> }
  | { status: 'done'; answerEntryId?: number }
  | { status: 'unanswered'; reason: string; detail?: string; entryId?: number }
)
