/**
 * Transport types of the agents RPC. Consumers should import them with `import type`.
 *
 * @see docs/agents.md — RPC contract
 *
 * @module
 */
import type { SubmissionRecord } from '@earendil-works/pi-durable'
import type { ModelThinkingLevel } from '@earendil-works/pi-ai'
import type { AgentEvent } from '@earendil-works/pi-durable'

/** A read-only projection of existing execution/contact/approval state, never a delivery ledger. */
export interface AttentionItem {
  source: 'execution' | 'contact' | 'approval'
  id: string
  reason: string
  lastProgressAt: number | null
  actions: ('cancel' | 'approve' | 'deny')[]
  toolName?: string
}

/** Origin of an asynchronous event ingested into the agent inbox. */
export type InboxEventSource = 'user' | 'webhook' | 'schedule' | 'peer' | 'mcp' | 'approval'

/** Session boundary mode when admitting an event. */
export type SessionMode = 'resume' | 'new'

/** Fast-ack event payload persisted before model or credential work runs. */
export interface IngestEventRequest {
  requestId: string
  source: InboxEventSource
  content: string
  sessionMode?: SessionMode
  whenBusy?: 'followUp' | 'steer' | 'interrupt'
  metadata?: Record<string, string>
}

/** Fast-ack acknowledgement returned after persisting to the local inbox. */
export interface IngestEventResponse {
  agentId: string
  eventId: string
  requestId: string
  queued: boolean
}

/** Initial permissions of a working agent created from chat. */
export type AgentPermissions = 'standard' | 'ask' | 'web'

/** Operator resolution of a deferred side-effecting tool call. */
export interface ResolveDeferredCallRequest {
  approvalId: string
  decision: 'approve' | 'deny'
  agentPermissions?: AgentPermissions
  note?: string
}

/** Resulting deferred call state and optional follow-up resume event ID. */
export interface ResolveDeferredCallResponse {
  approvalId: string
  state: 'approved' | 'denied' | 'expired'
  resumeEventId?: string
}

/** Read-only projection of a deferred call for operator attention or inspection. */
export interface DeferredCallView {
  approvalId: string
  toolName: string
  argumentsJson: string
  reason: string
  state: 'pending' | 'approved' | 'denied' | 'consumed' | 'expired'
  operatorNote?: string
  createdAt: number
  expiresAt: number
  decidedAt?: number
}

/** Shared extension payloads; references never grant cross-agent access. */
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
} from './extensions.ts'

/**
 * An event of an `AgentService.send` stream: Pi's events, preceded by `accepted` once the
 * message is admitted.
 */
export type AgentSendEvent =
  | AgentEvent
  | { type: 'accepted'; requestId: string; submissionId: number }

/** JSON payload of each named SSE event. Pi may emit a replacement snapshot after overflow. */
export type { AgentEvent } from '@earendil-works/pi-durable'

/** An owner-selected immutable MCP definition and its server-bound credential reference. */
export interface McpToolSelection {
  serverId: string
  serverRevision: number
  toolId: string
  modelName: string
  digest: string
  credentialId: string
  /** Omitted for read-only selections; set to `false` for write-capable MCP assignments. */
  readOnly?: boolean
}

/** The part of a configuration version that Pi and the memory copy use. */
export interface AgentConfig {
  model: { provider: string; modelId: string }
  systemPrompt: string
  thinkingLevel: ModelThinkingLevel
  webSearchRoute?: 'auto' | 'keyless'
  tools: string[]
  /** Only explicitly assigned, digest-pinned remote tools may join the registry. */
  mcp?: McpToolSelection[]
  /** Shared memory spaces the agent reads, earliest first; defaults to `["global"]`. */
  sharedSpaces: string[]
}

/** What the agent does with its long-term memory. */
export interface MemoryPolicy {
  /** Hand new entries to the memory agent after an idle period. */
  extract: boolean
  /** Offer the `remember` tool. */
  remember: boolean
}

/** One immutable configuration version of an agent. */
export interface AgentSettings extends AgentConfig {
  /** The shape of this object; 1 is the only one. */
  schemaVersion: 1
  description?: string
  labels?: string[]
  memoryPolicy: MemoryPolicy
  /** Per registered tool; a tool missing here is allowed. */
  toolPolicy?: Record<string, 'allow' | 'ask' | 'auto' | 'deny'>
}

/** A bounded day-aligned usage read, charged to the optional agent UUID. */
export interface UsageQuery {
  agentId?: string
  from: string
  to: string
  groupBy: 'day' | 'agent' | 'credential' | 'model'
  cursor?: string
  limit?: number
}

/** An exclusive descending sequence cursor over retained management audit rows. */
export interface AuditQuery {
  targetId?: string
  before?: number
  limit?: number
}

/** Lifecycle states of an agent. */
export type AgentStatus =
  | 'provisioning'
  | 'active'
  | 'pausing'
  | 'paused'
  | 'archived'
  | 'deleting'
  | 'deleted'

/** One registry row as `AgentService` returns it. */
export interface AgentSummary {
  agentId: string
  kind: 'working' | 'dedicated'
  displayName: string
  slug?: string
  status: AgentStatus
  /** The version requested in the registry. */
  desiredVersion: number
  /** The version the agent's object has fully applied. */
  appliedVersion: number
  /** Whether the desired version is not applied yet. */
  pending: boolean
  /** When a `deleting` agent's data is purged; set only while it is deleting. */
  purgeAfter?: number
  createdAt: number
  updatedAt: number
}

/** Create a working agent; the server assigns its ID. Reusing `requestId` returns the first. */
export interface CreateAgentRequest {
  requestId: string
  displayName: string
  slug?: string
  /** Version 1; the current defaults when left out. */
  settings?: AgentSettings
}

/** Change the display name or slug; `slug: null` removes it. */
export interface RenameAgentRequest {
  displayName?: string
  slug?: string | null
}

/** Write `settings` as version `expectedVersion + 1`. Reusing `requestId` returns the first. */
export interface UpdateConfigRequest {
  requestId: string
  settings: AgentSettings
  expectedVersion: number
  comment?: string
}

/** Write the settings of `toVersion` as version `expectedVersion + 1`. */
export interface RollbackConfigRequest {
  requestId: string
  toVersion: number
  expectedVersion: number
  comment?: string
}

/** A stored configuration version. */
export interface ConfigVersion {
  version: number
  settings: AgentSettings
  /** Host-recorded origin; this installation has no user identities or agent owners. */
  source: 'operator' | 'system'
  comment?: string
  createdAt: number
}

/** What an agent's object did with a pushed version. */
export interface ApplyResult {
  /** `pending` waits for idle; `stale` means this or a newer version was applied already. */
  state: 'applied' | 'pending' | 'stale' | 'failed'
  /** The version the object has applied after the call. */
  appliedVersion: number
}

/** The result of writing a version. */
export interface ConfigWriteResult {
  version: number
  apply: ApplyResult
}

/** What the seed made sure exists. */
export interface SeedResult {
  installId: string
  memoryAgentId: string
}

/** Reuse requestId when retrying the same message; a new turn needs a new ID. */
export interface SendMessageRequest {
  requestId: string
  content: string
  /** Reject new input unless this configuration is applied; receipt replays are unaffected. */
  expectedVersion?: number
  /** Defaults to followUp; steer joins at tool boundaries; interrupt aborts active work first. */
  whenBusy?: 'followUp' | 'steer' | 'interrupt'
}

/** Internal DO-to-DO provenance; set by sendTo, never inferred from message text. */
export interface AgentOrigin {
  senderAgentId: string
  hop: number
}

/** The acknowledgement that a message was durably admitted. */
export interface SendMessageResponse {
  agentId: string
  requestId: string
  submissionId: number
}

/** A snapshot of one agent, with its ID. */
export interface AgentSnapshotResponse {
  agentId: string
  snapshot: AgentSnapshot
}

/** The status of one submission, with the agent's ID. */
export interface SubmissionResponse {
  agentId: string
  submission: SubmissionStatus
}

/** One committed user or assistant message of the root conversation. */
export interface AgentMessage {
  entryId: number
  role: 'user' | 'assistant'
  text: string
}

/** Committed messages of the root conversation, and whether the agent is busy. */
export interface AgentSnapshot {
  messages: AgentMessage[]
  busy: boolean
}

/**
 * The status of one submission.
 *
 * @remarks
 * `unanswered` carries Pi's reason, such as `model_error`, and its detail as text, such as the
 * provider's error message. Non-string details are JSON-encoded.
 */
export type SubmissionStatus = { id: number; requestId: string } & (
  | { status: Exclude<SubmissionRecord['status'], 'unanswered' | 'done'> }
  | { status: 'done'; answerEntryId?: number }
  | { status: 'unanswered'; reason: string; detail?: string }
)

/** How a reservation repeats; times are epoch milliseconds, `end` exclusive. */
export type ScheduleRule =
  | { kind: 'once'; start: number }
  | { kind: 'interval'; start: number; every: number; end?: number }
  | { kind: 'cron'; start: number; expression: string; timezone: string; end?: number }

/** The lifecycle of a reservation. */
export type ScheduledTaskState = 'active' | 'paused' | 'completed' | 'cancelled' | 'failed'

/** The newest execution of a reservation; `submitted` means accepted, not successful. */
export interface ScheduledRunView {
  nominalAt: number
  state: 'dispatching' | 'submitted' | 'settled' | 'failed'
  outcome?: string
  settledAt?: number
}

/** One reservation an agent made with `schedule_task`, as `scheduledTasks` returns it. */
export interface ScheduledTaskView {
  taskId: string
  rule: ScheduleRule
  instruction: string
  /** `schedule` for reservations the owner asked for, `followup` for the agent's own timers. */
  category: 'schedule' | 'followup'
  sessionMode: SessionMode
  state: ScheduledTaskState
  /** The next nominal time, absent once nothing is due. */
  nextDue?: number
  latest?: ScheduledRunView
}

/** Filter by state; continue a listing with the previous page's `nextCursor`. */
export interface ScheduledTaskQuery {
  /** `open` reads active and paused reservations together, bounded by their shared quota. */
  state?: ScheduledTaskState | 'open'
  cursor?: string
}

/** Reservations in ID order, up to 50 per page or the 100 open reservations. */
export interface ScheduledTaskPage {
  tasks: ScheduledTaskView[]
  nextCursor?: string
}

/** What a memory record holds (docs/memory.md — Kinds). */
export type MemoryKind = 'fact' | 'instruction' | 'event' | 'task'

/** One active record in an agent's readable scopes (own + shared spaces); records are replaced, never edited. */
export interface MemoryView {
  memoryId: string
  kind: MemoryKind
  content: string
  /** How the record was written: by `remember`, extraction, consolidation, or from a shared space. */
  origin: 'remember' | 'extraction' | 'consolidation' | 'shared'
  /** The agent whose conversation the record came from. */
  sourceAgentId: string
  pinned: boolean
  importance: number
  /** When the conversation it came from happened, in epoch milliseconds. */
  observedAt: number
  /** When the record was written. */
  createdAt: number
}

/** Newest written first; continue with the previous page's `nextBefore`. */
export interface MemoryQuery {
  kind?: MemoryKind
  before?: string
  limit?: number
}

/** A page of an agent's memories. */
export interface MemoryPage {
  memories: MemoryView[]
  nextBefore?: string
}

/** A check of the daily consistency run. */
export type ConsistencyCheck =
  | 'credential_status'
  | 'coverage'
  | 'stuck_purge'
  | 'orphan_memory'
  | 'version_drift'

/** One anomaly a consistency run found, and what it did about it. */
export interface ConsistencyFinding {
  check: ConsistencyCheck
  /** The agent (or the agent ID of an orphaned memory scope) the finding is about. */
  agentId: string
  /** The credential the finding is about, for `credential_status`. */
  credentialId?: string
  /** States only, never IDs or secrets: the provider, versions, or purge step. */
  detail: string
  /** What `detail` says, as values a UI can word itself; absent in reports stored before it. */
  facts?: ConsistencyFacts
  /** `reported` needs the operator; the others were done by the run. */
  action: 'reported' | 'resumed' | 'repushed'
}

/** The values behind a finding's `detail`. Each check sets only the fields it names. */
export interface ConsistencyFacts {
  /** `credential_status`, `coverage`: the model provider; absent when the model names none. */
  provider?: string
  /** `credential_status`. */
  credentialStatus?: 'needs_reauth'
  /** `stuck_purge`: the step the purge was stuck at. */
  purgeFrom?: 'management' | 'memory' | 'archive' | 'object' | 'done'
  /** `stuck_purge`: the step after this run; absent when resuming failed. */
  purgeTo?: 'management' | 'memory' | 'archive' | 'object' | 'done' | 'deleted'
  /** `stuck_purge`: what kept the purge from its next step. */
  heldBy?: 'lease' | 'stop' | 'usage' | 'memory_job'
  /** `orphan_memory`: whether the registry lacks the agent or has deleted it. */
  agentStatus?: 'unregistered' | 'deleted'
  /** `version_drift`: the version the object had applied, and the agent's current one. */
  appliedVersion?: number
  currentVersion?: number
  /** `version_drift`: what the object did with the re-push; absent when it failed. */
  repush?: { state: 'applied' | 'pending' | 'stale' | 'failed'; appliedVersion: number }
  /** `stuck_purge`, `version_drift`: why resuming or re-pushing failed. */
  failure?: string
}

/** The latest daily consistency run, for the admin UI. */
export interface ConsistencyReport {
  startedAt: number
  finishedAt: number
  /** Whether every check reached the end of its rows; an incomplete run continues next time. */
  complete: boolean
  /** Checks that failed in this run; they resume from their last committed cursor. */
  failed: ConsistencyCheck[]
  /** Findings per check in this run. */
  counts: Record<ConsistencyCheck, number>
  /** The first findings of this run, at most 100. */
  findings: ConsistencyFinding[]
}

/** What an agent's settings can name: the registered tools and the models it can use. */
export interface AgentCatalog {
  /**
   * Optional tools agents enable by name in `AgentSettings.tools`, with the policy that applies
   * when `toolPolicy` leaves the tool out.
   */
  tools: {
    name: string
    description: string
    policy: 'allow' | 'ask'
    /** Initial policy for new agents; older catalogs omit it. */
    standardPolicy?: 'allow' | 'ask' | 'auto'
  }[]
  /** The installed Pi catalog's models whose provider has an active credential. */
  models: { provider: string; modelId: string; name: string }[]
}

/** A registered provider credential, without any secret material (docs/credentials.md). */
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
  /** Latest observed selection start from daily ingestion, not proof of a billed call. */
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
  /** `device` shows a code; `redirect` asks for the URL or code the browser was left with. */
  mode: 'redirect' | 'device'
  authorizationUrl: string
  /** The code to enter on the provider's site, for `mode: 'device'`. */
  userCode?: string
  /** Sealed for the agents Worker; pass it back unchanged. */
  login: string
  expiresAt: number
}

/** Whether a stored credential can authenticate, without returning the secret. */
export interface CredentialProbe {
  provider: string
  source: string
}

/** The agents a credential reaches: those whose model uses its provider, while it is not revoked. */
export interface CredentialCoverage {
  credential: CredentialMetadata
  agents: string[]
}

/** A confirmed revocation, or the new affected set the operator must review before another attempt. */
export interface ReviewedCredentialRevocation {
  credentialId: string
  status: 'revoked' | 'coverage_changed'
  affectedAgents: string[]
}

/** Token counters and catalog amounts of one usage bucket. */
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

/** One group of `AgentService.usage`, keyed by its JSON array group key. */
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

/** A page of `AgentService.usage` with its freshness (docs/usage.md — Daily usage reads). */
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

/** One retained management audit row; `detail` holds IDs, versions, and names, never secrets. */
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

/** A page of `AgentService.audit`, newest first. */
export interface AuditPage {
  entries: AuditView[]
  nextCursor: number | null
}
