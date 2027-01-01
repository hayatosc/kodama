export const WORKSPACE_MENTION_LIMIT = 10

import type { JsonValue } from '@earendil-works/chord/json'
import type {
  AssistantMessage,
  Message,
  ModelThinkingLevel,
  Tool,
  Usage,
} from '@earendil-works/pi-ai'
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
import type { AttachmentRef } from './protocol/attachments.ts'
import type { AvatarChoice } from './protocol/avatar.ts'

export type { AvatarChoice }

export interface AttentionItem {
  source: 'execution' | 'contact' | 'approval'
  id: string
  reason: string
  lastProgressAt: number | null
  actions: ('cancel' | 'approve' | 'deny')[]
  toolName?: string
}

export type InboxEventSource = 'user' | 'webhook' | 'schedule' | 'peer' | 'mcp' | 'approval'

export type SessionMode = 'resume' | 'new'

export interface IngestEventRequest {
  requestId: string
  source: InboxEventSource
  content: string
  sessionMode?: SessionMode
  whenBusy?: 'followUp' | 'steer' | 'interrupt'
  metadata?: Record<string, string>
}

export interface IngestEventResponse {
  agentId: string
  eventId: string
  requestId: string
  queued: boolean
}

export type AgentPermissions = 'standard' | 'ask' | 'web'

export interface CreateAgentOverrides {
  agentPermissions?: AgentPermissions
  agentAvatar?: AvatarChoice
}

export interface ChoicePrompt {
  kind: 'question' | 'instructions'
  question: string
  choices: { label: string; detail: string }[]
}

export interface ResolveDeferredCallRequest extends CreateAgentOverrides {
  selected?: number[]
  approvalId: string
  decision: 'approve' | 'deny'
  scope?: 'once' | 'session' | 'always'
  note?: string
}

export interface ResolveDeferredCallResponse {
  approvalId: string
  state: 'approved' | 'denied' | 'expired'
  resumeEventId?: string
}

export interface DeferredCallView {
  prompt?: ChoicePrompt
  approvalId: string
  grantTarget?: string
  toolName: string
  argumentsJson: string
  reason: string
  state: 'pending' | 'approved' | 'denied' | 'consumed' | 'expired'
  operatorNote?: string
  createdAt: number
  expiresAt: number
  decidedAt?: number
}

export type {
  AgentNotification,
  ArtifactMetadata,
  ArtifactUpload,
  CompletionNotice,
  CompletionOutcome,
  CompletionReference,
  ContactResult,
  NotificationItem,
  NotificationPage,
  NotificationQuery,
  NotificationRead,
} from './protocol/contracts.ts'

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

export const MCP_TOOL_LIMIT = 256

export interface McpToolSelection {
  serverId: string
  serverRevision: number
  toolId: string
  modelName: string
  digest: string
  credentialId: string
  readOnly?: boolean
}

export interface AgentConfig {
  model: { provider: string; modelId: string }
  systemPrompt: string
  thinkingLevel: ModelThinkingLevel
  webSearchRoute?: 'auto' | 'keyless'
  tools: string[]
  mcp?: McpToolSelection[]
  sharedSpaces: string[]
}

export interface MemoryPolicy {
  extract: boolean
  remember: boolean
}

export interface AgentPresetRef {
  id: string
  version: number
}

export interface AgentSettings extends AgentConfig {
  schemaVersion: 1
  description?: string
  labels?: string[]
  disabledMcpServerIds?: string[]
  memoryPolicy: MemoryPolicy
  toolPolicy?: Record<string, 'allow' | 'ask' | 'auto' | 'deny'>
  preset?: AgentPresetRef
}

export interface UsageQuery {
  agentId?: string
  from: string
  to: string
  groupBy: 'day' | 'agent' | 'credential' | 'model'
  cursor?: string
  limit?: number
}

export interface AuditQuery {
  targetId?: string
  action?: string
  source?: 'operator' | 'system'
  from?: number
  to?: number
  search?: string
  before?: number
  limit?: number
}

export type AgentStatus =
  | 'provisioning'
  | 'active'
  | 'pausing'
  | 'paused'
  | 'archived'
  | 'deleting'
  | 'deleted'

export interface AgentSummary {
  agentId: string
  kind: 'working' | 'dedicated'
  displayName: string
  slug?: string
  avatar?: AvatarChoice
  status: AgentStatus
  desiredVersion: number
  appliedVersion: number
  pending: boolean
  purgeAfter?: number
  createdAt: number
  updatedAt: number
  main?: boolean
  mainGeneration?: number
}

export interface MainAgentState {
  agentId?: string
  generation: number
  updatedAt?: number
}

export interface SetMainAgentRequest {
  agentId: string
  expectedAgentId?: string
  expectedGeneration: number
}

export interface CreateAgentRequest {
  requestId: string
  displayName: string
  slug?: string
  avatar?: AvatarChoice
  settings?: AgentSettings
}

export type WorkspaceStatus = 'active' | 'archived'
export type WorkspaceParticipation = 'proactive' | 'normal' | 'quiet' | 'mentioned'

export interface WorkspaceMemberView {
  agentId: string
  displayName: string
  avatar?: AvatarChoice
  status: AgentStatus
  participation: WorkspaceParticipation
}

export interface WorkspaceSummary {
  workspaceId: string
  name: string
  status: WorkspaceStatus
  members: WorkspaceMemberView[]
  revision: number
  lastMessageSeq: number
  unreadCount: number
  working: boolean
  createdAt: number
  updatedAt: number
}

export interface WorkspaceView extends WorkspaceSummary {
  instructions: string
}

export type WorkspaceFreshness = 'fresh' | 'stale' | 'unavailable'

export interface WorkspaceDiscoveryQuery {
  query?: string
  status?: WorkspaceStatus
  waiting?: boolean
  cursor?: string
  limit?: number
}

export interface WorkspaceDiscoveryItem {
  workspaceId: string
  name: string
  status: WorkspaceStatus
  goals: string
  members: WorkspaceMemberView[]
  createdAt: number
  updatedAt: number
  working: boolean
  lastMessageSeq: number
  link: string
  freshness: WorkspaceFreshness
}

export interface WorkspaceDiscoveryPage {
  workspaces: WorkspaceDiscoveryItem[]
  nextCursor?: string
}

export interface WorkspaceOverviewTopic {
  seq: number
  content: string
  createdAt: number
}

export interface WorkspaceOverviewDecision {
  memoryId: string
  kind: string
  content: string
  observedAt: number
  createdAt: number
  sourceAvailable: boolean
}

export interface WorkspaceOverview {
  available: boolean
  workspaceId: string
  name?: string
  status?: WorkspaceStatus
  goals?: string
  members?: WorkspaceMemberView[]
  createdAt?: number
  updatedAt?: number
  working?: boolean
  lastMessageSeq?: number
  link?: string
  recentTopics?: WorkspaceOverviewTopic[]
  decisions?: WorkspaceOverviewDecision[]
  works?: WorkspaceWorkSummary[]
  freshness: WorkspaceFreshness
}

export interface WorkspaceStatusView {
  available: boolean
  workspaceId: string
  name?: string
  status?: WorkspaceStatus
  working?: boolean
  activeTurnCount?: number
  lastMessageSeq?: number
  createdAt?: number
  updatedAt?: number
  link?: string
  works?: WorkspaceWorkSummary[]
  freshness: WorkspaceFreshness
}

export interface WorkspaceListFilter {
  status?: WorkspaceStatus
  query?: string
  memberAgentId?: string
}

export interface CreateWorkspaceRequest {
  requestId: string
  name: string
  instructions?: string
  memberIds: string[]
}

export interface UpdateWorkspaceRequest {
  requestId: string
  name?: string
  instructions?: string
}

export interface ChangeWorkspaceMembersRequest {
  requestId: string
  memberIds: string[]
  /**
   * Members the caller based its edit on. When given, the edit is refused if the membership has
   * changed since, so a stale list cannot undo another edit.
   */
  expectedMemberIds?: string[]
}

export interface SetWorkspaceMemberParticipationRequest {
  requestId: string
  agentId: string
  participation: WorkspaceParticipation
}

export interface WorkspaceLifecycleRequest {
  requestId: string
}

export type WorkspaceMessageActor =
  | { kind: 'operator' }
  | { kind: 'system' }
  | { kind: 'agent'; agentId: string; displayName: string; avatar?: AvatarChoice }

export interface WorkspaceMessageView {
  seq: number
  messageId: string
  requestId: string
  workId?: string
  actor: WorkspaceMessageActor
  content: string
  context?: string
  mentions: string[]
  everyone?: boolean
  replyToMessageId?: string
  turnId?: string
  createdAt: number
}

export type WorkspaceTurnState = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface WorkspaceTurnView {
  turnId: string
  messageId: string
  agentId: string
  state: WorkspaceTurnState
  attempt: number
  createdAt: number
  startedAt?: number
  settledAt?: number
  error?: string
  resultMessageId?: string
  retryOfTurnId?: string
  partialText?: string
  optional?: boolean
  declined?: boolean
  slot?: number
  roundId?: string
}

export interface WorkspaceSendRequest {
  requestId: string
  content: string
  context?: string
  mentions?: string[]
  everyone?: boolean
  replyToMessageId?: string
}

export interface WorkspaceSendResponse {
  message: WorkspaceMessageView
  turns: WorkspaceTurnView[]
  needsMemberSelection: boolean
  routing?: boolean
  cancelledTurns?: WorkspaceTurnView[]
}

export interface WorkspaceStopRequest {
  turnId?: string
}

export interface WorkspaceStopResponse {
  stoppedTurnIds: string[]
  turns: WorkspaceTurnView[]
  cancelledRouteMessageIds?: string[]
}

export interface WorkspaceRetryRequest {
  requestId: string
  turnId: string
}

export interface WorkspaceRetryResponse {
  turn: WorkspaceTurnView
}

export interface WorkspaceHistoryQuery {
  before?: number
  limit?: number
}

export interface WorkspaceHistoryPage {
  messages: WorkspaceMessageView[]
  turns: WorkspaceTurnView[]
  routingMessageIds?: string[]
  nextBefore?: number
  readPosition: number
  files?: WorkspaceFileView[]
  filesRevision?: number
}

export interface WorkspaceMarkReadRequest {
  lastReadSeq: number
}

export interface WorkspaceReadPosition {
  lastReadSeq: number
}

export interface WorkspaceSubscribeOptions {
  detail?: boolean
}

export type WorkspaceStreamEvent =
  | { type: 'list'; workspaces: WorkspaceSummary[] }
  | {
      type: 'snapshot'
      workspaceId: string
      workspace: WorkspaceView
      messages: WorkspaceMessageView[]
      turns: WorkspaceTurnView[]
      routingMessageIds?: string[]
      readPosition: number
      works?: WorkspaceWorkSummary[]
      projectRevision?: number
      files?: WorkspaceFileView[]
      filesRevision?: number
    }
  | {
      type: 'summary'
      workspaceId: string
      /** Instructions are sent to detail subscribers only. */
      workspace: WorkspaceSummary & { instructions?: string }
    }
  | { type: 'message'; workspaceId: string; message: WorkspaceMessageView }
  | { type: 'turn'; workspaceId: string; turn: WorkspaceTurnView }
  | { type: 'turn_delta'; workspaceId: string; turnId: string; delta: string }
  | { type: 'turn_reset'; workspaceId: string; turnId: string }
  | { type: 'route'; workspaceId: string; messageId: string; active: boolean }
  | { type: 'read'; workspaceId: string; readPosition: number }
  | { type: 'work'; workspaceId: string; workId: string; revision: number }
  | { type: 'files'; workspaceId: string; revision: number; sourceWorkIds?: string[] }
  | { type: 'schedule'; workspaceId: string; scheduleId: string }

export interface AgentPresetSummary {
  id: string
  version: number
  kind: 'working' | 'dedicated'
  displayName: string
  defaultSlug?: string
  avatar?: AvatarChoice
  tagline: string
  summary: string
  highlights: readonly string[]
  scheduleSummaries: readonly string[]
}

export interface CreateAgentFromPresetRequest {
  requestId: string
  presetId: string
  displayName?: string
  slug?: string
  timezone?: string
}

export interface ApplyAgentPresetRequest {
  requestId: string
  presetId: string
  timezone?: string
}

export interface ApplyAgentPresetResult {
  agent: AgentSummary
  config: ConfigWriteResult
  skillsWritten: number
  schedulesSeeded: number
}

export interface RenameAgentRequest {
  displayName?: string
  slug?: string | null
}

export interface UpdateConfigRequest {
  requestId: string
  settings: AgentSettings
  expectedVersion: number
  comment?: string
}

export interface RollbackConfigRequest {
  requestId: string
  toVersion: number
  expectedVersion: number
  comment?: string
}

export interface ConfigVersion {
  version: number
  settings: AgentSettings
  source: 'operator' | 'system'
  comment?: string
  createdAt: number
}

export interface ApplyResult {
  state: 'applied' | 'pending' | 'stale' | 'failed'
  appliedVersion: number
}

export interface ConfigWriteResult {
  version: number
  apply: ApplyResult
}

export interface SeedResult {
  installId: string
  memoryAgentId: string
}

export type HandoffRewrite = {
  handoffKey: string
  expectedRevision: number
  selectedWorkspaceId?: string
}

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

export type ScheduleRule =
  | { kind: 'once'; start: number }
  | { kind: 'interval'; start: number; every: number; end?: number }
  | { kind: 'cron'; start: number; expression: string; timezone: string; end?: number }

export type ScheduledTaskState = 'active' | 'paused' | 'completed' | 'cancelled' | 'failed'

export interface ScheduledRunView {
  nominalAt: number
  state: 'dispatching' | 'submitted' | 'settled' | 'failed'
  outcome?: string
  settledAt?: number
}

export interface ScheduledTaskView {
  taskId: string
  rule: ScheduleRule
  instruction: string
  category: 'schedule' | 'followup'
  sessionMode: SessionMode
  state: ScheduledTaskState
  nextDue?: number
  executions?: number
  maxExecutions?: number
  latest?: ScheduledRunView
}

export interface ScheduledTaskQuery {
  state?: ScheduledTaskState | 'open'
  cursor?: string
}

export interface ScheduledTaskPage {
  tasks: ScheduledTaskView[]
  nextCursor?: string
}

export type MemoryKind = 'fact' | 'instruction' | 'event' | 'task'

export interface MemoryView {
  memoryId: string
  kind: MemoryKind
  content: string
  origin: 'remember' | 'extraction' | 'consolidation' | 'shared'
  sourceAgentId: string
  pinned: boolean
  importance: number
  observedAt: number
  createdAt: number
}

export interface MemoryQuery {
  kind?: MemoryKind
  before?: string
  limit?: number
}

export interface MemoryReport {
  day: string
  added: number
  updated: number
  invalidated: number
  reprioritized: number
  skills: number
  tasks: number
}

export interface MemoryPage {
  memories: MemoryView[]
  nextBefore?: string
}

export type WorkspaceMemoryScopeKind = 'workspace' | 'agent' | 'shared'

export interface WorkspaceMemorySourceView {
  kind: 'agent' | 'workspace' | 'memory'
  id: string
  entries?: { from: number; to: number }
  actorKind?: 'operator' | 'agent'
  actorAgentId?: string | null
  mentions?: string[]
  everyone?: boolean
  replyToMessageId?: string | null
  available: boolean
}

export interface WorkspaceMemoryView {
  memoryId: string
  scope: string
  scopeKind: WorkspaceMemoryScopeKind
  kind: MemoryKind
  content: string
  origin: MemoryView['origin']
  importance: number
  pinned: boolean
  required: boolean
  overrides: boolean
  observedAt: number
  createdAt: number
  revision: number
  source: WorkspaceMemorySourceView
}

export interface WorkspaceMemoryQuery {
  kind?: MemoryKind
  before?: string
  limit?: number
}

export interface WorkspaceMemoryPage {
  memories: WorkspaceMemoryView[]
  nextBefore?: string
  sharedScopes?: string[]
}

export interface WorkspaceMemoryMutation {
  requestId: string
  action: 'correct' | 'delete' | 'move'
  memoryId: string
  revision: number
  content?: string
  kind?: MemoryKind
  importance?: number
  scope?: string
}

export interface WorkspaceMemoryMutationResult {
  status: 'applied' | 'conflict' | 'stale' | 'declined'
  memoryId?: string
  reason?: string
}

export interface WorkspaceMemorySourceOpen {
  memoryId: string
}

export interface WorkspaceMemorySourceOpenResult {
  available: boolean
  quote?: string
  conversationName?: string
  seq?: number
  messageId?: string
}

export type ConsistencyCheck =
  | 'credential_status'
  | 'coverage'
  | 'stuck_purge'
  | 'orphan_memory'
  | 'version_drift'

export interface ConsistencyFinding {
  check: ConsistencyCheck
  agentId: string
  credentialId?: string
  detail: string
  facts?: ConsistencyFacts
  action: 'reported' | 'resumed' | 'repushed'
}

export interface ConsistencyFacts {
  provider?: string
  credentialStatus?: 'needs_reauth'
  purgeFrom?: 'management' | 'memory' | 'archive' | 'object' | 'done'
  purgeTo?: 'management' | 'memory' | 'archive' | 'object' | 'done' | 'deleted'
  heldBy?: 'lease' | 'stop' | 'usage' | 'memory_job'
  agentStatus?: 'unregistered' | 'deleted'
  appliedVersion?: number
  currentVersion?: number
  repush?: { state: 'applied' | 'pending' | 'stale' | 'failed'; appliedVersion: number }
  failure?: string
}

export interface ConsistencyReport {
  startedAt: number
  finishedAt: number
  complete: boolean
  failed: ConsistencyCheck[]
  counts: Record<ConsistencyCheck, number>
  findings: ConsistencyFinding[]
}

export interface AgentCatalog {
  tools: {
    name: string
    description: string
    policy: 'allow' | 'ask'
    standardPolicy?: 'allow' | 'ask' | 'auto'
  }[]
  models: { provider: string; modelId: string; name: string }[]
  mcpTools?: Record<string, { serverName: string; remoteName: string }>
}

export interface CredentialMetadata {
  credentialId: string
  kind:
    | 'api_key'
    | 'oauth_subscription'
    | 'mcp_bearer'
    | 'mcp_oauth'
    | 'mcp_client'
    | 'mcp_transaction'
  provider: string
  status: 'active' | 'revoked' | 'needs_reauth'
  revision: number
  fingerprint: string
  last4: string
  createdAt: number
  lastUsedAt: number | null
  expiresAt: number | null
  lastRefreshedAt: number | null
  refreshFailures: number
  lastRefreshFailureAt: number | null
  lastRefreshFailureCategory: 'rejected' | 'transient' | 'malformed' | 'failed' | null
}

/** One provider the settings catalog can connect, from the installed Pi provider list. */
export interface ProviderCatalogEntry {
  id: string
  name: string
  /** Chat models Pi ships for this provider. Dynamic catalogs can be empty until a credential exists. */
  modelCount: number
  /** Whether an API key can be stored for this provider. */
  apiKey: boolean
  /** Present when Pi ships a subscription or OAuth login for this provider. */
  oauth?: {
    name: string
    subscription: boolean
    label: string
    flow: 'redirect' | 'device' | 'client'
  }
  /** Native web_search models. Absent when this provider has no native route. */
  searchModels?: SearchModelChoice[]
  /** Saved native search model, or null to use the agent's model. */
  searchModel?: string | null
}

/** A Pi catalog model that can run this provider's native web_search route. */
export interface SearchModelChoice {
  modelId: string
  name: string
}

/** The saved native web_search model for one provider. */
export interface ProviderSearchSetting {
  provider: string
  searchModel: string | null
}

export interface ReviewSettings {
  provider: string
  modelId: string
}

export interface ReviewTurnRequest extends ReviewSettings {
  systemPrompt: string
  messages: Message[]
  tools: Tool[]
}

export interface ReviewFinding {
  id: string
  severity: 'high' | 'medium' | 'low'
  path: string
  line: number
  message: string
  state: 'open' | 'fixed' | 'rejected'
  evidence?: string
}

export type ReviewProgress = { phase: 'diff' | 'initial' | 'trace' | 'sweep' | 'publish' }

export interface ReviewMetrics {
  turns: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
  files: number
  lines: number
  reusedTurns: number
}

export interface ReviewRun extends ReviewSettings {
  metrics?: ReviewMetrics
  repo: string
  number: number
  title: string
  head: string
  startedAt: string
  updatedAt: string
  result:
    | ReviewProgress
    | { failed: true }
    | { findings: ReviewFinding[]; skipped?: 'review_diff_too_large' }
}

export type ReviewSummary = Omit<ReviewRun, 'result' | 'metrics'> & {
  result:
    | ReviewProgress
    | { failed: true }
    | { total: number; open: number; skipped?: 'review_diff_too_large' }
}

export type ReviewFindingsRequest = Pick<ReviewRun, 'repo' | 'number' | 'startedAt' | 'updatedAt'>

/** Providers the operator can connect, and which one new agents use when one is connected. */
export interface ProviderCatalog {
  providers: ProviderCatalogEntry[]
  /** The preferred default when it has a credential, otherwise another connected provider. */
  defaultProvider: string | null
}

/** A started subscription sign-in: where to continue, and what finishing it needs back. */
export interface SubscriptionLoginStart {
  provider: string
  /** `device` shows a code; `redirect` asks for a URL or code; `prompt` asks for Pi's next question. */
  mode: 'redirect' | 'device' | 'prompt'
  authorizationUrl: string
  /** The code to enter on the provider's site, for `mode: 'device'`. */
  userCode?: string
  /** Pi's current question, when the sign-in is waiting on the operator. */
  prompt?: {
    type: 'text' | 'secret' | 'select' | 'manual_code'
    message: string
    placeholder?: string
    options?: { id: string; label: string }[]
  }
  /** A status line from Pi, such as exchanging the code or enabling models. */
  progress?: string
  /** Sealed for the agents Worker; pass it back unchanged. */
  login: string
  expiresAt: number
}

/** The agents a credential reaches: those whose model uses its provider, while it is not revoked. */
export interface CredentialCoverage {
  credential: CredentialMetadata
  agents: string[]
}

export interface ReviewedCredentialRevocation {
  credentialId: string
  status: 'revoked' | 'coverage_changed'
  affectedAgents: string[]
}

export interface UsageTotals {
  attempts: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  totalTokens: number
  reasoning: number
  cacheWrite1h: number
  reasoningReported: number
  cacheWrite1hReported: number
  payAsYouGoCatalogCostUsd: number
  subscriptionApiEquivalentUsd: number
  unattributedCatalogCostUsd: number
}

export interface UsageGroup {
  key: string
  attempts: number
  failed: number
  rateLimited: number
  unknown: number
  notApplicable: number
  reported: UsageTotals
  partial: UsageTotals
}

export interface UsageReport {
  groups: UsageGroup[]
  nextCursor: string | null
  freshness: {
    sources: number
    pendingSources: number
    oldestCheckedAt: number | null
    checkedAt: number
    incomplete: boolean
  }
}

export interface AuditView {
  seq: number
  opId: string
  at: number
  source: 'operator' | 'system'
  action: string
  targetKind: 'agent' | 'system'
  targetId: string
  detail: Record<string, string | number | boolean | null | string[]>
}

export interface AuditPage {
  entries: AuditView[]
  nextCursor: number | null
}

export type HandoffState = 'proposed' | 'sending' | 'opened' | 'sent' | 'dismissed' | 'failed'
export type HandoffAction = 'open' | 'send'

export interface HandoffNewWorkspace {
  name: string
  instructions?: string
  memberIds: string[]
}

export interface HandoffDestination {
  workspaceId: string
  revision: number
  name: string
  instructions: string
  memberIds: string[]
  updatedAt: number
}

export interface HandoffView {
  handoffKey: string
  state: HandoffState
  action: HandoffAction
  sourceAgentId: string
  sourceRequestId: string
  sourceSubmissionIds: string[]
  sourceLink?: string
  mainAgentId: string
  mainGeneration: number
  candidateWorkspaceIds: string[]
  selectedWorkspaceId?: string
  newWorkspace?: HandoffNewWorkspace
  requestText: string
  summary?: string
  resultWorkspaceId?: string
  resultMessageId?: string
  destinationLink?: string
  needsMemberSelection?: boolean
  error?: string
  revision: number
  createdAt: number
  updatedAt: number
}

export interface HandoffProposalInput {
  action: HandoffAction
  requestText: string
  summary?: string
  workspaceIds?: string[]
  selectedWorkspaceId?: string
  newWorkspace?: {
    name: string
    instructions?: string
    memberIds?: string[]
  }
}

export interface HandoffUpdateRequest {
  expectedRevision: number
  action?: HandoffAction
  requestText?: string
  summary?: string
  workspaceIds?: string[]
  selectedWorkspaceId?: string
  newWorkspace?: {
    name: string
    instructions?: string
    memberIds?: string[]
  }
}

export interface HandoffConfirmRequest {
  expectedRevision?: number
  selectedWorkspaceId?: string
  explicitInput?: boolean
}

export interface HandoffDismissRequest {
  expectedRevision?: number
}

export interface HandoffRetryRequest {
  expectedRevision?: number
}

export type WorkStatus =
  | 'queued'
  | 'running'
  | 'waiting_input'
  | 'waiting_approval'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface WorkFollowUpRequest {
  requestId: string
  content: string
  mode: 'followUp' | 'steer'
}
export interface WorkControlRequest {
  requestId: string
}
export interface WorkApprovalDecisionRequest {
  requestId: string
  approvalId: string
  decision: 'approve' | 'deny'
  note?: string
}
export interface WorkAnswerRequest {
  requestId: string
  approvalId: string
  selected?: number[]
}

export type WorkScheduleState = 'active' | 'paused' | 'suspended' | 'cancelled' | 'exhausted'

export interface WorkScheduleCreateRequest {
  requestId: string
  workspaceId: string
  sourceMessageId: string
  assigneeAgentId: string
  title: string
  context?: string
  inputIds?: string[]
  allowedTools?: string[]
  everySeconds: number
  startAt?: number
  maxExecutions?: number
}

export interface WorkScheduleControlRequest {
  requestId: string
  action: 'pause' | 'resume' | 'cancel'
}

export interface WorkScheduleView {
  scheduleId: string
  workspaceId: string
  sourceMessageId: string
  assigneeAgentId: string
  title: string
  context: string
  inputIds: string[]
  allowedTools?: string[]
  everySeconds: number
  startAt: number
  maxExecutions: number
  executions: number
  state: WorkScheduleState
  nextDue?: number
  latestWorkId?: string
  latestRequestId?: string
  latestWorkStatus?: WorkStatus
  createdAt: number
  updatedAt: number
}

export interface WorkStartRequest {
  requestId: string
  workspaceId: string
  sourceMessageId: string
  assigneeAgentId: string
  title: string
  context?: string
  inputIds?: string[]
  allowedTools?: string[]
}

export const WORK_STATUSES = [
  'queued',
  'running',
  'waiting_input',
  'waiting_approval',
  'paused',
  'completed',
  'failed',
  'cancelled',
] as const

export interface WorkspaceWorkSummary {
  workId: string
  workspaceId: string
  assigneeAgentId: string
  title: string
  status: WorkStatus
  sourceMessageId?: string
  reportState?: WorkReportState
  reportMessageId?: string
  revision: number
  updatedAt: number
  link?: string
}

export interface WorkProgressCall {
  approvalId: string
  kind: 'question' | 'approval'
  question?: string
  choices?: { index?: number; label: string; detail: string }[]
  minSelections?: number
  maxSelections?: number
  toolName?: string
  reason?: string
  target?: string
  expiresAt?: number
}

export interface WorkProgressView extends WorkView {
  pending: WorkProgressCall[]
  history: { role: 'user' | 'assistant'; text: string }[]
  retryable?: boolean
}

export type WorkReportState = 'none' | 'pending' | 'published' | 'retryable' | 'rejected'

export type WorkspaceFileState = 'uploading' | 'ready' | 'deleting' | 'deleted'

export type WorkspaceFileSourceKind = 'operator' | 'dm_import' | 'work'

export interface WorkspaceFileView {
  fileId: string
  sourceKind: WorkspaceFileSourceKind
  workspaceId: string
  authorAgentId?: string
  sourceWorkId?: string
  sourceMessageId?: string
  filename: string
  mediaType: string
  size: number
  state: WorkspaceFileState
  createdAt: number
  expiresAt: number
}

export interface WorkspaceFileUploadRequest {
  requestId: string
  filename: string
  mediaType: string
  bytes: Uint8Array
}

export interface WorkspaceFileDeleteRequest {
  requestId: string
  fileId: string
}

export interface WorkspaceDmImportRequest {
  requestId: string
  agentId: string
  artifactId: string
}

export interface WorkspaceFileListQuery {
  before?: string
  limit?: number
}

export interface WorkspaceFileDownload {
  file: WorkspaceFileView
  bytes: Uint8Array
}

export interface WorkView {
  workId: string
  allowedTools?: string[]
  workspaceId: string
  sourceAgentId: string
  sourceMessageId: string
  sourceRequestId: string
  assigneeAgentId: string
  title: string
  context: string
  inputIds: string[]
  status: WorkStatus
  submissionId?: number
  error?: string
  reportState?: WorkReportState
  reportMessageId?: string
  reportError?: string
  revision: number
  createdAt: number
  updatedAt: number
}

export const REVIEW_LEASE_MS = 45 * 60_000
export const REVIEW_DIFF_BYTES = 12_000_000

export interface ReviewSessionKey {
  repositoryId: string
  number: number
  runId: string
  attempt: string
}

export type ReviewComment = Omit<ReviewFinding, 'state' | 'evidence'> & {
  side: 'LEFT' | 'RIGHT'
  suggestion?: string
}

export interface ReviewLookup {
  name: 'read' | 'grep' | 'find' | 'ls'
  args: Record<string, string | number | boolean>
}

export interface ReviewLookupResult {
  text: string
  isError?: boolean
  headPath?: string
  start?: number
  end?: number
}

export interface ReviewPatch {
  path: string
  patch: string
  modified: boolean
}

export type ReviewPrior = ReviewFinding & { side?: 'LEFT' | 'RIGHT' }

export type ReviewStep =
  | {
      op: 'begin'
      settings: ReviewSettings
      ci: string
      prior?: ReviewPrior[]
    }
  | { op: 'diff'; nonce: string; base: string; files: ReviewPatch[]; incremental?: boolean }
  | { op: 'oversized'; nonce: string }
  | { op: 'results'; nonce: string; results: ReviewLookupResult[] }

export type ReviewStepResult =
  | { phase: 'diff'; nonce: string }
  | {
      phase: 'initial' | 'trace' | 'sweep'
      nonce: string
      commands: ReviewLookup[]
      metrics?: ReviewMetrics
    }
  | { phase: 'publish'; metrics?: ReviewMetrics }

export type ReviewSessionRequest = ReviewSessionKey &
  (
    | { op: 'start'; head: string; pull?: { repo: string; title: string; base: string } }
    | { op: 'read' }
    | { op: 'publish'; findings?: ReviewComment[]; metrics?: ReviewMetrics }
    | { op: 'complete'; head: string; base?: string; delivered?: string[] }
    | { op: 'stop'; reported?: true }
  )

export interface ReviewSessionState {
  settings?: ReviewSettings
  metrics?: ReviewMetrics
  lastCompletedBase?: string
  base?: string
  timedOutRepo?: string
  inferenceDeadline?: number
  startedAt: string
  head: string
  lastCompletedHead?: string
  readyToPublish?: boolean
  skipped?: 'review_diff_too_large'
  pending?: ReviewComment[]
  delivered?: string[]
  active: boolean
}
