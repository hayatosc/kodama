import type { SubmissionRecord } from '@earendil-works/pi-durable'
import type { ModelThinkingLevel } from '@earendil-works/pi-ai'
import type { AgentEvent } from '@earendil-works/pi-durable'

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

export interface ResolveDeferredCallRequest {
  approvalId: string
  decision: 'approve' | 'deny'
  scope?: 'once' | 'session' | 'always'
  agentPermissions?: AgentPermissions
  note?: string
}

export interface ResolveDeferredCallResponse {
  approvalId: string
  state: 'approved' | 'denied' | 'expired'
  resumeEventId?: string
}

export interface DeferredCallView {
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
} from './contracts.ts'

export type AgentSendEvent =
  | AgentEvent
  | { type: 'accepted'; requestId: string; submissionId: number }

export type { AgentEvent } from '@earendil-works/pi-durable'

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

export interface AgentSettings extends AgentConfig {
  schemaVersion: 1
  description?: string
  labels?: string[]
  disabledMcpServerIds?: string[]
  memoryPolicy: MemoryPolicy
  toolPolicy?: Record<string, 'allow' | 'ask' | 'auto' | 'deny'>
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
  status: AgentStatus
  desiredVersion: number
  appliedVersion: number
  pending: boolean
  purgeAfter?: number
  createdAt: number
  updatedAt: number
}

export interface CreateAgentRequest {
  requestId: string
  displayName: string
  slug?: string
  settings?: AgentSettings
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

export interface SendMessageRequest {
  requestId: string
  content: string
  expectedVersion?: number
  sessionMode?: SessionMode
  whenBusy?: 'followUp' | 'steer' | 'interrupt'
}

export interface AgentOrigin {
  senderAgentId: string
  hop: number
}

export interface SendMessageResponse {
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
  | { status: 'unanswered'; reason: string; detail?: string }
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

export interface MemoryPage {
  memories: MemoryView[]
  nextBefore?: string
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
