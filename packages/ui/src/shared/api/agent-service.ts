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
  ConfigVersion,
  ConfigWriteResult,
  DeferredCallView,
  MemoryPage,
  MemoryQuery,
  NotificationPage,
  NotificationQuery,
  ResolveDeferredCallRequest,
  ResolveDeferredCallResponse,
  ScheduledTaskPage,
  ScheduledTaskQuery,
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
}

/** The UI Worker's bindings and variables (wrangler.jsonc). It holds no D1 and no secret. */
export interface UiEnv {
  AGENT_SERVICE: AgentServiceRpc
  /** The Cloudflare Access team domain, such as `example.cloudflareaccess.com`. */
  ACCESS_TEAM_DOMAIN: string
  /** The Access application's audience (AUD) tag. */
  ACCESS_AUD: string
}
