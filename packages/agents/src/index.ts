/**
 * The agents Worker's single default entrypoint: `AgentService` for conversation and management
 * RPC, alongside the `Agent` Durable Object class.
 *
 * @see docs/agents.md — RPC contract
 *
 * @module
 */
import * as v from 'valibot'
import { safeFailure } from './lib/errors.ts'
import type { ArtifactMetadata, ArtifactUpload } from './extensions.ts'
import { notifyMcpAssignments } from './mcp/registration/servers.service.ts'
import { manageMcp } from './mcp/registration/operations.service.ts'
import {
  resumeAuthenticatedMcpDiscovery,
  recoverMcpRegistrations,
} from './mcp/registration/chat.service.ts'
import { manageMcpOAuth, recoverMcpOAuth } from './mcp/authorization/operations.service.ts'
import { WorkerEntrypoint } from 'cloudflare:workers'
import * as credentialFlows from './credentials/management.service.ts'
import { forgetExpiredSubscriptionLogins } from './credentials/subscription-login.repository.ts'
import {
  finishSubscriptionLogin,
  startSubscriptionLogin,
} from './credentials/subscription-login.ts'
import { createCredentialStore } from './credentials/store.service.ts'
import { listProviderCatalog } from './credentials/provider-catalog.ts'
import { listProviderCredentials } from './credentials/vault.repository.ts'
import type { AgentEnv } from './env.ts'
import type {
  AgentSnapshotResponse,
  DeferredCallView,
  IngestEventRequest,
  IngestEventResponse,
  NotificationPage,
  NotificationQuery,
  NotificationRead,
  ResolveDeferredCallRequest,
  ResolveDeferredCallResponse,
  SendMessageRequest,
  SendMessageResponse,
  SubmissionResponse,
  MemoryPage,
  MemoryQuery,
  ScheduledTaskPage,
  ScheduledTaskQuery,
  AgentStatus,
  AgentSummary,
  ConfigVersion,
  ConfigWriteResult,
  CreateAgentRequest,
  RenameAgentRequest,
  RollbackConfigRequest,
  SeedResult,
  UpdateConfigRequest,
  ConsistencyReport,
  AgentCatalog,
  CredentialProbe,
  ProviderCatalog,
} from './protocol.ts'
import { reconcileAgents } from './control-plane/workflows/reconcile.service.ts'
import { aggregateUsage } from './control-plane/workflows/usage.service.ts'
import { readUsage } from './control-plane/usage.service.ts'
import { UsageQuerySchema, AuditQuerySchema } from './validation.ts'
import type { UsageQuery, AuditQuery } from './protocol.ts'
import { readAudit } from './control-plane/audit.service.ts'
import { managementDb } from './control-plane/db.ts'
import type { AgentUse } from './control-plane/lifecycle.ts'
import { admitAgent } from './control-plane/registry.service.ts'
import { MEMORY_AGENT_NAME } from './memory/jobs.ts'
import { memoryDb, readableScopes } from './memory/store/db.ts'
import { listMemories } from './memory/store/records.repository.ts'
import { createAgentModels } from './control-plane/models.ts'
import { agentTools } from './tools/index.ts'
import { defaultToolPolicy } from './agent/runtime/tool-permissions.ts'
import { standardToolPolicy } from './control-plane/config.ts'
import * as flows from './control-plane/workflows/agents.service.ts'
import type { ManagementCall } from './control-plane/workflows/agents.service.ts'
import { seed, seedProviders } from './control-plane/workflows/seed.service.ts'
import * as lifecycle from './control-plane/workflows/lifecycle.service.ts'
import { purgeAgents } from './control-plane/workflows/purge.service.ts'
import {
  checkConsistency,
  consistencyReport,
} from './control-plane/workflows/consistency.service.ts'
import { installationId } from './control-plane/installation.service.ts'
import {
  CreateAgentSchema,
  UpdateConfigSchema,
  RollbackConfigSchema,
  ListFilterSchema,
  HistoryPageSchema,
  RenameAgentSchema,
  NotificationQuerySchema,
  NotificationReadSchema,
  MemoryQuerySchema,
  ScheduledTaskQuerySchema,
  ExtensionPageSchema,
  parseAgentId,
  parseAgentRef,
  ProviderIdSchema,
  parseIngestEvent,
  parseInput,
  parseResolveDeferredCall,
} from './validation.ts'

/**
 * The one Durable Object class, bound as `AGENTS`: a working agent, or the dedicated agent registered
 * under the object's name, such as the memory agent.
 */
export { AgentObject as Agent } from './agent-object.ts'

/**
 * Service-binding RPC entrypoint for the UI server and other trusted Workers.
 *
 * @remarks
 * Conversation methods admit registered working-agent UUIDs before forwarding to Durable Objects;
 * unknown IDs never create objects, and dedicated agents cannot be addressed through those methods.
 * Management methods validate their input and call the registry flows. The calling Worker
 * authenticates access to this single-operator installation. No user identity is accepted from
 * callers or model arguments. Direct input provenance is stamped by this host after admission.
 * There is no public HTTP interface.
 */
export default class AgentService extends WorkerEntrypoint<AgentEnv> {
  /** Reject HTTP requests: agents are reached only through RPC. */
  override async fetch(_request: Request): Promise<Response> {
    return new Response('Use a Cloudflare RPC service binding.', { status: 404 })
  }

  /**
   * The daily cron trigger: push configuration versions the objects have not applied, ingest usage,
   * purge deleted agents whose grace period has passed, forget expired ChatGPT logins, check
   * consistency, then the memory agent consolidates what changed in the last day.
   */
  override async scheduled(controller: ScheduledController): Promise<void> {
    try {
      const result = await reconcileAgents({
        env: this.env,
        db: managementDb(this.env.MANAGEMENT_DB),
        models: createAgentModels(),
        source: 'system',
        now: controller.scheduledTime,
      })
      if (result.behind > 0) console.warn('Agents still behind their configuration', result)
    } catch (error) {
      console.error('Configuration reconciliation failed', safeFailure(error))
    }
    try {
      await aggregateUsage({ ...this.#systemCall(), now: controller.scheduledTime })
    } catch (error) {
      console.error('Usage sweep failed', safeFailure(error))
    }
    try {
      const purge = await purgeAgents({ ...this.#systemCall(), env: this.env })
      if (purge.pending > 0) console.warn('Deleted agents still being purged', purge)
    } catch (error) {
      console.error('Agent purge failed', safeFailure(error))
    }
    try {
      // Tokens kept for a login whose finish never came back must not wait for another finish.
      await forgetExpiredSubscriptionLogins(
        managementDb(this.env.MANAGEMENT_DB),
        controller.scheduledTime,
      )
    } catch (error) {
      console.error('Forgetting expired subscription logins failed', safeFailure(error))
    }
    try {
      const report = await checkConsistency({ ...this.#systemCall(), env: this.env })
      if (!report.complete) console.warn('Consistency check incomplete', report.failed)
    } catch (error) {
      console.error('Consistency check failed', safeFailure(error))
    }
    try {
      await recoverMcpOAuth(managementDb(this.env.MANAGEMENT_DB))
      await recoverMcpRegistrations(this.#systemCall(), this.env.CREDENTIAL_KEK_V1)
      await notifyMcpAssignments(this.#systemCall())
    } catch {
      console.error('MCP recovery failed')
    }
    await this.env.AGENTS.getByName(MEMORY_AGENT_NAME).consolidate(controller.scheduledTime)
  }

  /**
   * The agent's stub, after validating the ID and admitting it from the registry right before the
   * call.
   *
   * @throws {@link TypeError} When `agentId` is not a UUID, or not a working agent in the registry.
   * @throws {@link Error} Starting `agent_unavailable:`, when the agent's state does not allow `use`.
   */
  async #agent(agentId: string, use: AgentUse) {
    const objectName = await admitAgent(
      managementDb(this.env.MANAGEMENT_DB),
      parseAgentId(agentId),
      use,
    )
    return this.env.AGENTS.getByName(objectName)
  }

  /** Manage the shared MCP catalog and explicit per-agent selections; this is private RPC only. */
  async mcpManage(input: unknown) {
    return manageMcp(this.#call(), this.env.CREDENTIAL_KEK_V1, this.env.KODAMA_UI_ORIGIN, input)
  }

  /** OAuth facade for a trusted authenticated UI; no tokens, verifiers or client secrets are returned. */
  async mcpAuth(input: unknown) {
    const call = this.#call()
    const result = await manageMcpOAuth(
      call.db,
      this.env.CREDENTIAL_KEK_V1,
      this.env.KODAMA_UI_ORIGIN,
      input,
    )
    if (
      result &&
      typeof result === 'object' &&
      'requestId' in result &&
      typeof result.requestId === 'string' &&
      'credentialId' in result &&
      typeof result.credentialId === 'string'
    ) {
      const discovery = await resumeAuthenticatedMcpDiscovery(
        call,
        this.env.CREDENTIAL_KEK_V1,
        result.requestId,
        result.credentialId,
      )
      return { ...result, discovery }
    }
    return result
  }

  /** Internal automation is distinguishable in audit without inventing a user identity. */
  #systemCall(): ManagementCall {
    return {
      env: this.env,
      db: managementDb(this.env.MANAGEMENT_DB),
      models: createAgentModels(),
      source: 'system',
      now: Date.now(),
    }
  }

  /** The private service binding is the authenticated operator boundary. */
  #call(): ManagementCall {
    return { ...this.#systemCall(), source: 'operator' }
  }

  /** Return existing execution, contact, and approval waits and available actions. */
  async attention(agentId: string) {
    const agent = await this.#agent(agentId, 'read')
    using result = await agent.attention()
    return Array.from(result)
  }

  /** List recent and pending deferred tool call approvals for this agent. */
  async deferredCalls(agentId: string): Promise<DeferredCallView[]> {
    const agent = await this.#agent(agentId, 'read')
    using result = await agent.deferredCalls()
    return Array.from(result)
  }

  /** Page pending approvals independently of the retained decision history. */
  async pendingApprovals(agentId: string, page: { cursor?: string; limit?: number } = {}) {
    const input = parseInput(ExtensionPageSchema, page)
    const agent = await this.#agent(agentId, 'read')
    using result = await agent.pendingApprovals(input)
    return { calls: result.calls, ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}) }
  }

  /** Approve or deny a pending deferred tool call and queue a follow-up resume event. */
  async resolveDeferredCall(
    agentId: string,
    request: ResolveDeferredCallRequest,
  ): Promise<ResolveDeferredCallResponse> {
    const input = parseResolveDeferredCall(request)
    const agent = await this.#agent(agentId, 'chat')
    using result = await agent.resolveDeferredCall(input)
    return {
      approvalId: result.approvalId,
      state: result.state,
      ...(result.resumeEventId === undefined ? {} : { resumeEventId: result.resumeEventId }),
    }
  }

  /** Read retained management events without exposing credential envelopes or appending read events. */
  async audit(request: AuditQuery) {
    const call = this.#call()
    return readAudit(call.db, parseInput(AuditQuerySchema, request))
  }

  /** Catalog-priced usage, with subscription references and incomplete measurements separated. */
  async usage(request: UsageQuery) {
    const call = this.#call()
    return readUsage(call.db, parseInput(UsageQuerySchema, request), call.now)
  }

  /**
   * Pi's providers and how each one authenticates, plus the provider new agents will use.
   * The preferred default is used when that provider has a credential; otherwise any connected
   * provider with a model is.
   */
  async providerCatalog(): Promise<ProviderCatalog> {
    const call = this.#call()
    const providers = listProviderCatalog()
    const active = (await listProviderCredentials(call.db))
      .filter((credential) => credential.status === 'active')
      .map((credential) => credential.provider)
    const connected = new Set(active)
    const withModels = providers.filter((entry) => entry.modelCount > 0).map((entry) => entry.id)
    const fallback = withModels.filter((id) => connected.has(id)).sort()
    const preferred = this.env.DEFAULT_MODEL_PROVIDER
    return {
      providers,
      defaultProvider: connected.has(preferred) ? preferred : (fallback[0] ?? null),
    }
  }

  /**
   * Resolve the provider's stored credential, refreshing an OAuth token when it is due, and return
   * only where the auth came from.
   */
  async probeCredential(provider: string): Promise<CredentialProbe> {
    return credentialFlows.credentialRpc(async () => {
      const call = this.#call()
      const id = parseInput(ProviderIdSchema, provider)
      const store = createCredentialStore(
        call.db,
        async () => 'probe',
        () => this.env.CREDENTIAL_KEK_V1,
      )
      const resolved = await createAgentModels(store.store).getAuth(id)
      if (!resolved) throw new Error('credential_unavailable: provider is not configured')
      return { provider: id, source: resolved.source ?? 'stored credential' }
    })
  }

  /**
   * The registered optional tools and the installed models of the providers with an active
   * credential, for settings editors.
   */
  async catalog(): Promise<AgentCatalog> {
    const usable = new Set(
      (await listProviderCredentials(this.#call().db))
        .filter((credential) => credential.status === 'active')
        .map((credential) => credential.provider),
    )
    return {
      tools: agentTools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        policy: defaultToolPolicy(tool.name),
        standardPolicy: standardToolPolicy(tool.name) ?? defaultToolPolicy(tool.name),
      })),
      models: createAgentModels()
        .getModels()
        .filter((model) => usable.has(model.provider))
        .map((model) => ({ provider: model.provider, modelId: model.id, name: model.name })),
    }
  }

  /** The latest daily consistency run: counts, findings, and whether it was complete. */
  async consistencyReport(): Promise<ConsistencyReport | undefined> {
    return consistencyReport(this.#call())
  }

  /** Run the consistency check now, as the daily cron does, and return its report. */
  async checkConsistency(): Promise<ConsistencyReport> {
    return checkConsistency({ ...this.#call(), env: this.env })
  }

  /** Lazily obtain the installation identity for authentication without creating agents. */
  async getInstallationId(): Promise<string> {
    const call = this.#call()
    return installationId(call.db, call.now)
  }

  /**
   * Create the installation's starting rows if missing: the installation ID, the memory agent with
   * its version 1, and the first agent. Idempotent.
   */
  async seed(): Promise<SeedResult> {
    return seed(this.#call())
  }

  /** The model providers `seed` needs an active credential for until the installation is seeded. */
  async seedProviders(): Promise<string[]> {
    return seedProviders(this.env)
  }

  /**
   * Create a working agent; the server assigns its UUID.
   *
   * @throws {@link TypeError} When the request is invalid or the slug is taken.
   */
  async createAgent(request: CreateAgentRequest): Promise<AgentSummary> {
    const call = this.#call()
    const input = parseInput(CreateAgentSchema, request)
    return flows.createAgent(call, {
      requestId: input.requestId,
      displayName: input.displayName,
      ...(input.slug === undefined ? {} : { slug: input.slug }),
      ...(input.settings === undefined ? {} : { settings: input.settings }),
    })
  }

  /** Registry rows, newest first, with desired and applied versions. */
  async listAgents(
    filter: { kind?: 'working' | 'dedicated'; status?: AgentStatus } = {},
  ): Promise<AgentSummary[]> {
    return flows.listAgents(this.#call(), parseInput(ListFilterSchema, filter))
  }

  /**
   * One registry row, with desired and applied versions.
   *
   * @throws {@link TypeError} When the agent is unknown.
   */
  async getAgent(agentId: string): Promise<AgentSummary> {
    return flows.getAgent(this.#call(), parseAgentId(agentId))
  }

  /**
   * The agent a UUID, slug, or unique UUID prefix names.
   *
   * @throws {@link TypeError} When nothing matches, or a prefix is ambiguous (with candidates).
   */
  async resolveAgent(ref: string): Promise<AgentSummary> {
    return flows.resolveAgent(this.#call(), parseAgentRef(ref))
  }

  /**
   * Change the display name or slug; the UUID never changes.
   *
   * @throws {@link TypeError} When the agent is unknown, the change is invalid, or the slug is taken.
   */
  async renameAgent(agentId: string, change: RenameAgentRequest): Promise<AgentSummary> {
    return flows.renameAgent(
      this.#call(),
      parseAgentId(agentId),
      parseInput(RenameAgentSchema, change),
    )
  }

  /**
   * Pause an active agent. It refuses new input at once, stops its current run before the next
   * model request or tool call, withdraws queued input, and stays paused across restarts.
   *
   * @throws {@link TypeError} When the agent is unknown or dedicated.
   * @throws {@link Error} Starting `lifecycle_conflict:`, when the agent is archived or deleting.
   */
  async pauseAgent(agentId: string): Promise<AgentSummary> {
    return lifecycle.pauseAgent(this.#call(), parseAgentId(agentId))
  }

  /**
   * Resume a paused agent.
   *
   * @throws {@link Error} Starting `lifecycle_conflict:`, when the agent is not paused.
   */
  async resumeAgent(agentId: string): Promise<AgentSummary> {
    return lifecycle.resumeAgent(this.#call(), parseAgentId(agentId))
  }

  /**
   * Archive an active or paused agent: it stops like a pause, keeps its history, memory, and
   * configuration readable, and accepts nothing until it is restored.
   *
   * @throws {@link Error} Starting `lifecycle_conflict:`, when the agent cannot be archived now.
   */
  async archiveAgent(agentId: string): Promise<AgentSummary> {
    return lifecycle.archiveAgent(this.#call(), parseAgentId(agentId))
  }

  /**
   * Restore an archived agent to `active`.
   *
   * @throws {@link Error} Starting `lifecycle_conflict:`, when the agent is not archived.
   */
  async restoreAgent(agentId: string): Promise<AgentSummary> {
    return lifecycle.restoreAgent(this.#call(), parseAgentId(agentId))
  }

  /**
   * Delete a working agent. It refuses all execution at once; after a seven-day grace period the
   * daily purge removes its configuration, grants, memory, archive, artifacts, and object, and
   * keeps its row as a `deleted` tombstone so its UUID is never reused. Its slug is freed.
   *
   * @throws {@link TypeError} When the agent is unknown or dedicated.
   * @throws {@link Error} Starting `lifecycle_conflict:`, while the agent is pausing, or when it is
   *   the last working agent that is not being deleted.
   */
  async deleteAgent(agentId: string): Promise<AgentSummary> {
    return lifecycle.deleteAgent(this.#call(), parseAgentId(agentId))
  }

  /**
   * The desired configuration version.
   *
   * @throws {@link TypeError} When the agent is unknown.
   */
  async getConfig(agentId: string): Promise<ConfigVersion> {
    return flows.getConfig(this.#call(), parseAgentId(agentId))
  }

  /**
   * Write a new version on top of `expectedVersion` and push it; it applies from the agent's next
   * turn.
   *
   * @throws {@link TypeError} When the agent is unknown or the request is invalid.
   * @throws {@link Error} Starting `version_conflict:`, when another version was written first.
   */
  async updateConfig(agentId: string, request: UpdateConfigRequest): Promise<ConfigWriteResult> {
    const call = this.#call()
    const input = parseInput(UpdateConfigSchema, request)
    return flows.updateConfig(call, parseAgentId(agentId), {
      requestId: input.requestId,
      settings: input.settings,
      expectedVersion: input.expectedVersion,
      ...(input.comment === undefined ? {} : { comment: input.comment }),
    })
  }

  /** Versions newest first: who changed what, and when. */
  async configHistory(
    agentId: string,
    page: { before?: number; limit?: number } = {},
  ): Promise<ConfigVersion[]> {
    return flows.configHistory(
      this.#call(),
      parseAgentId(agentId),
      parseInput(HistoryPageSchema, page),
    )
  }

  /**
   * Write the settings of `toVersion` as a new version and push it.
   *
   * @throws {@link TypeError} When the agent or the version is unknown.
   * @throws {@link Error} Starting `version_conflict:`, when another version was written first.
   */
  async rollbackConfig(
    agentId: string,
    request: RollbackConfigRequest,
  ): Promise<ConfigWriteResult> {
    const call = this.#call()
    const input = parseInput(RollbackConfigSchema, request)
    return flows.rollbackConfig(call, parseAgentId(agentId), {
      requestId: input.requestId,
      toVersion: input.toVersion,
      expectedVersion: input.expectedVersion,
      ...(input.comment === undefined ? {} : { comment: input.comment }),
    })
  }

  /** Register an encrypted API credential; returns metadata only. */
  async putCredential(request: unknown) {
    return credentialFlows.credentialRpc(async () =>
      credentialFlows.putCredential(this.#call(), this.env, request),
    )
  }

  /**
   * Start signing in with a provider subscription (ChatGPT): the address to open, and a sealed
   * login to pass back with the address the browser ends on.
   */
  async startSubscriptionLogin(request: unknown) {
    const provider = typeof request === 'string' ? request : undefined
    const input =
      provider !== undefined
        ? { provider }
        : parseInput(
            v.object({
              provider: ProviderIdSchema,
              clientId: v.optional(v.string()),
              clientSecret: v.optional(v.string()),
              enterpriseDomain: v.optional(v.string()),
              gateway: v.optional(v.string()),
            }),
            request,
          )
    return credentialFlows.credentialRpc(async () =>
      startSubscriptionLogin(this.#call(), this.env, input.provider, input),
    )
  }

  /**
   * Register the subscription from the pasted callback address as its provider's credential;
   * repeating it is a no-op.
   */
  async finishSubscriptionLogin(request: unknown) {
    return credentialFlows.credentialRpc(async () =>
      finishSubscriptionLogin(this.#call(), this.env, request),
    )
  }

  /** List credential metadata under the common management caller contract. */
  async listCredentials() {
    return credentialFlows.credentialRpc(async () => credentialFlows.listCredentials(this.#call()))
  }

  /** Preview affected agents before revoking a credential. */
  async credentialCoverage(credentialId: string) {
    return credentialFlows.credentialRpc(async () =>
      credentialFlows.credentialCoverage(this.#call(), credentialId),
    )
  }

  /** Disable a credential and clear its envelope with an atomic D1 audit record. */
  async revokeCredential(credentialId: string) {
    return credentialFlows.credentialRpc(async () =>
      credentialFlows.revokeCredential(this.#call(), credentialId),
    )
  }

  /** Revoke only if the agents affected still match those the operator confirmed. */
  async revokeReviewedCredential(credentialId: string, reviewedAgents: string[]) {
    return credentialFlows.credentialRpc(async () =>
      credentialFlows.revokeReviewedCredential(this.#call(), credentialId, reviewedAgents),
    )
  }

  /** Store arbitrary bytes under the admitted working agent; no public URL is created. */
  async uploadArtifact(agentId: string, input: ArtifactUpload): Promise<ArtifactMetadata> {
    using result = await (await this.#agent(agentId, 'chat')).uploadArtifact(input)
    const { artifactId, filename, mediaType, size, createdAt, expiresAt } = result
    return { artifactId, filename, mediaType, size, createdAt, expiresAt }
  }

  /** Page only this agent's ready, unexpired metadata. */
  async listArtifacts(
    agentId: string,
    page: { cursor?: string; limit?: number } = {},
  ): Promise<ArtifactMetadata[]> {
    using result = await (await this.#agent(agentId, 'read')).listArtifacts(page)
    return Array.from(result)
  }

  /** Download binary data; the calling Worker must not render active content inline. */
  async downloadArtifact(
    agentId: string,
    artifactId: string,
  ): Promise<ArtifactMetadata & { bytes: Uint8Array }> {
    using result = await (await this.#agent(agentId, 'read')).downloadArtifact(artifactId)
    const { filename, mediaType, size, createdAt, expiresAt, bytes } = result
    return { artifactId, filename, mediaType, size, createdAt, expiresAt, bytes }
  }

  /** Retryable deletion; absent local IDs are no-ops, but corrupt owner keys reject. */
  async deleteArtifact(agentId: string, artifactId: string): Promise<void> {
    return (await this.#agent(agentId, 'read')).deleteArtifact(artifactId)
  }

  /** An SSE stream of the agent's events, starting with a snapshot. */
  async subscribe(agentId: string): Promise<ReadableStream<Uint8Array>> {
    return (await this.#agent(agentId, 'read')).subscribe()
  }

  /**
   * Admit a message and stream its run as SSE until its submission settles.
   *
   * @throws {@link TypeError} When the message is invalid; nothing is admitted.
   */
  async send(agentId: string, message: SendMessageRequest): Promise<ReadableStream<Uint8Array>> {
    return (await this.#agent(agentId, 'chat')).send(message)
  }

  /** Stop the current run and withdraw queued input; resolves once the agent is idle. */
  async cancel(agentId: string): Promise<void> {
    return (await this.#agent(agentId, 'read')).cancel()
  }

  /**
   * Durably admit a message without waiting for the answer.
   *
   * @remarks
   * Reusing a request ID with the same content returns the first submission.
   */
  async sendMessage(agentId: string, message: SendMessageRequest): Promise<SendMessageResponse> {
    const submissionId = await (await this.#agent(agentId, 'chat')).sendMessage(message)
    return { agentId, requestId: message.requestId, submissionId }
  }

  /**
   * Fast-ack event ingestion into the agent's durable inbox without waiting for model execution.
   */
  async ingestEvent(agentId: string, request: IngestEventRequest): Promise<IngestEventResponse> {
    const input = parseIngestEvent(request)
    using result = await (await this.#agent(agentId, 'chat')).ingestEvent(input)
    return {
      agentId: result.agentId,
      eventId: result.eventId,
      requestId: result.requestId,
      queued: result.queued,
    }
  }

  /** List the admitted working agent's inbox; paused and archived agents remain readable. */
  async notifications(agentId: string, query: NotificationQuery = {}): Promise<NotificationPage> {
    const input = parseInput(NotificationQuerySchema, query)
    using page = await (await this.#agent(agentId, 'read')).notifications(input)
    return {
      notifications: page.notifications,
      ...(page.nextBefore === undefined ? {} : { nextBefore: page.nextBefore }),
    }
  }

  /** The admitted working agent's reservations; paused and archived agents remain readable. */
  async scheduledTasks(
    agentId: string,
    query: ScheduledTaskQuery = {},
  ): Promise<ScheduledTaskPage> {
    const input = parseInput(ScheduledTaskQuerySchema, query)
    using page = await (await this.#agent(agentId, 'read')).scheduledTasks(input)
    return {
      tasks: page.tasks,
      ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
    }
  }

  /**
   * The admitted agent's readable active memories (its own scope plus its configured
   * shared spaces), newest first. Reading does not count as a use.
   */
  async memories(agentId: string, query: MemoryQuery = {}): Promise<MemoryPage> {
    const input = parseInput(MemoryQuerySchema, query)
    const id = parseAgentId(agentId)
    await admitAgent(managementDb(this.env.MANAGEMENT_DB), id, 'read')
    const config = await (await this.#agent(id, 'read')).getConfig()
    const scopes = readableScopes(id, config.sharedSpaces)
    const page = await listMemories(memoryDb(this.env.MEMORY_DB), scopes, input)
    return {
      memories: page.memories,
      ...(page.nextBefore === undefined ? {} : { nextBefore: page.nextBefore }),
    }
  }

  /** Acknowledge one exact sequence agent-wide without deleting the referenced result. */
  async readNotification(agentId: string, request: NotificationRead): Promise<boolean> {
    const input = parseInput(NotificationReadSchema, request)
    return (await this.#agent(agentId, 'read')).readNotification(input)
  }

  /** Committed user and assistant messages, and whether the agent is busy. */
  async snapshot(agentId: string): Promise<AgentSnapshotResponse> {
    using snapshot = await (await this.#agent(agentId, 'read')).snapshot()
    return { agentId, snapshot }
  }

  /** The status of the submission with this request ID, if there is one. */
  async submission(agentId: string, requestId: string): Promise<SubmissionResponse | undefined> {
    using submission = await (await this.#agent(agentId, 'read')).submission(requestId)
    return submission === undefined ? undefined : { agentId, submission }
  }
}
