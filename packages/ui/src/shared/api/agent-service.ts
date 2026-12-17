/**
 * The `AgentService` methods the UI Worker calls over its service binding, typed with the agents
 * package's protocol. The UI imports no agents code: this mirrors the RPC contract with
 * `import type` only (docs/agents.md — Management RPC, RPC contract).
 *
 * @module
 */

import type {
  AgentCatalog,
  AgentStatus,
  AgentSummary,
  AuditPage,
  AuditQuery,
  ConfigVersion,
  ConfigWriteResult,
  ConsistencyReport,
  CredentialCoverage,
  CredentialMetadata,
  CredentialProbe,
  ProviderCatalog,
  RenameAgentRequest,
  ReviewedCredentialRevocation,
  RollbackConfigRequest,
  SubscriptionLoginStart,
  UsageQuery,
  UsageReport,
  DeferredCallView,
  MemoryPage,
  MemoryQuery,
  NotificationPage,
  NotificationQuery,
  NotificationRead,
  ResolveDeferredCallRequest,
  ResolveDeferredCallResponse,
  ScheduledTaskPage,
  ScheduledTaskQuery,
  SeedResult,
  SendMessageRequest,
  SendMessageResponse,
  UpdateConfigRequest,
} from '@kodama/agents/protocol'

/** The `AgentService` RPC methods the UI uses. */
export interface AgentServiceRpc {
  listAgents(filter?: {
    kind?: 'working' | 'dedicated'
    status?: AgentStatus
  }): Promise<AgentSummary[]>
  getAgent(agentId: string): Promise<AgentSummary>
  getConfig(agentId: string): Promise<ConfigVersion>
  updateConfig(agentId: string, request: UpdateConfigRequest): Promise<ConfigWriteResult>
  catalog(): Promise<AgentCatalog>
  subscribe(agentId: string): Promise<ReadableStream<Uint8Array>>
  sendMessage(agentId: string, message: SendMessageRequest): Promise<SendMessageResponse>
  cancel(agentId: string): Promise<void>
  notifications(agentId: string, query?: NotificationQuery): Promise<NotificationPage>
  readNotification(agentId: string, request: NotificationRead): Promise<boolean>
  scheduledTasks(agentId: string, query?: ScheduledTaskQuery): Promise<ScheduledTaskPage>
  memories(agentId: string, query?: MemoryQuery): Promise<MemoryPage>
  pendingApprovals(
    agentId: string,
    page?: { cursor?: string; limit?: number },
  ): Promise<{ calls: DeferredCallView[]; nextCursor?: string }>
  resolveDeferredCall(
    agentId: string,
    request: ResolveDeferredCallRequest,
  ): Promise<ResolveDeferredCallResponse>

  // Management (docs/agents.md — Management RPC, Lifecycle; docs/credentials.md)
  seed(): Promise<SeedResult>
  seedProviders(): Promise<string[]>
  renameAgent(agentId: string, change: RenameAgentRequest): Promise<AgentSummary>
  configHistory(
    agentId: string,
    page?: { before?: number; limit?: number },
  ): Promise<ConfigVersion[]>
  rollbackConfig(agentId: string, request: RollbackConfigRequest): Promise<ConfigWriteResult>
  pauseAgent(agentId: string): Promise<AgentSummary>
  resumeAgent(agentId: string): Promise<AgentSummary>
  archiveAgent(agentId: string): Promise<AgentSummary>
  restoreAgent(agentId: string): Promise<AgentSummary>
  deleteAgent(agentId: string): Promise<AgentSummary>
  listCredentials(): Promise<CredentialMetadata[]>
  providerCatalog(): Promise<ProviderCatalog>
  probeCredential(provider: string): Promise<CredentialProbe>
  putCredential(request: {
    expectedCredentialId: string | null
    requestId: string
    provider: string
    secret: string
  }): Promise<CredentialMetadata>
  credentialCoverage(credentialId: string): Promise<CredentialCoverage>
  startSubscriptionLogin(request: {
    provider: string
    clientId?: string
    clientSecret?: string
    enterpriseDomain?: string
    gateway?: string
  }): Promise<SubscriptionLoginStart>
  finishSubscriptionLogin(request: {
    expectedCredentialId: string | null
    login: string
    callbackUrl: string
  }): Promise<CredentialMetadata>
  revokeReviewedCredential(
    credentialId: string,
    reviewedAgents: string[],
  ): Promise<ReviewedCredentialRevocation>
  usage(query: UsageQuery): Promise<UsageReport>
  audit(query: AuditQuery): Promise<AuditPage>
  consistencyReport(): Promise<ConsistencyReport | undefined>
  checkConsistency(): Promise<ConsistencyReport>
}

/** The UI Worker's bindings and variables (wrangler.jsonc). It holds no D1 and no secret. */
export interface UiEnv {
  AGENT_SERVICE: AgentServiceRpc
  /** The Cloudflare Access team domain, such as `example.cloudflareaccess.com`. */
  ACCESS_TEAM_DOMAIN: string
  /** The Access application's audience (AUD) tag. */
  ACCESS_AUD: string
}
