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
  CredentialRefs,
  RenameAgentRequest,
  RollbackConfigRequest,
  SubscriptionLoginStart,
  UsageQuery,
  UsageReport,
  DeferredCallView,
  MemoryPage,
  MemoryQuery,
  NotificationPage,
  NotificationQuery,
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
  scheduledTasks(agentId: string, query?: ScheduledTaskQuery): Promise<ScheduledTaskPage>
  memories(agentId: string, query?: MemoryQuery): Promise<MemoryPage>
  deferredCalls(agentId: string): Promise<DeferredCallView[]>
  resolveDeferredCall(
    agentId: string,
    request: ResolveDeferredCallRequest,
  ): Promise<ResolveDeferredCallResponse>

  // Management (docs/agents.md — Management RPC, Lifecycle; docs/credentials.md)
  seed(credentials?: CredentialRefs): Promise<SeedResult>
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
  putCredential(request: {
    requestId: string
    provider: string
    secret: string
  }): Promise<CredentialMetadata>
  credentialCoverage(credentialId: string): Promise<CredentialCoverage>
  startSubscriptionLogin(provider: 'openai', reauthorizes?: string): Promise<SubscriptionLoginStart>
  finishSubscriptionLogin(request: {
    login: string
    callbackUrl: string
  }): Promise<CredentialMetadata>
  assignCredential(
    credentialId: string,
    target: string,
  ): Promise<{ credentialId: string; agents: { agentId: string; version: number }[] }>
  replaceCredential(
    credentialId: string,
    agentId: string,
    replaces: string,
  ): Promise<{ moved: boolean }>
  unassignCredential(
    credentialId: string,
    agentId: string,
  ): Promise<{ credentialId: string; agents: { agentId: string; version: number }[] }>
  revokeCredential(
    credentialId: string,
    options?: { reviewed?: { references: string[]; grants: string[]; pending: string[] } },
  ): Promise<{ credentialId: string; status: 'revoked'; affectedAgents: string[] }>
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
