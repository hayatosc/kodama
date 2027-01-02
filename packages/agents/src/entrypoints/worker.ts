import { reviewSessionObjectName, workspaceObjectName } from '../protocol/object-names.ts'
import type { AgentServiceRpc } from '../protocol/service.ts'
import { ReviewSessionSchema } from '../domains/reviews/session.ts'
import * as v from 'valibot'
import { safeFailure } from '../shared/errors.ts'
import type { ArtifactMetadata, ArtifactUpload } from '../protocol/artifacts.ts'
import { DAILY_MAINTENANCE_CRON } from '../protocol/maintenance.ts'
import { listMcpToolNames } from '../domains/mcp/registration/catalog-db.ts'
import { notifyMcpAssignments } from '../domains/mcp/registration/servers.ts'
import { manageMcp } from '../domains/mcp/registration/operations.ts'
import {
  reconcileSyncedMcpFleet,
  syncSyncedMcpServersToAgent,
} from '../domains/mcp/registration/sync.ts'
import {
  resumeAuthenticatedMcpDiscovery,
  recoverMcpRegistrations,
} from '../domains/mcp/registration/chat.ts'
import { manageMcpOAuth, recoverMcpOAuth } from '../domains/mcp/authorization/operations.ts'
import { WorkerEntrypoint } from 'cloudflare:workers'
import * as credentialFlows from '../domains/credentials/management.ts'
import { forgetExpiredSubscriptionLogins } from '../domains/credentials/subscription-login-db.ts'
import {
  finishSubscriptionLogin,
  startSubscriptionLogin,
} from '../domains/credentials/subscription-login.ts'
import { listProviderCatalog } from '../domains/credentials/provider-catalog.ts'
import * as reviews from '../domains/reviews/review.ts'
import { listProviderSearchModels } from '../domains/registry/web-search.ts'
import { setProviderSearchModel as writeProviderSearchModel } from '../domains/registry/web-search.ts'
import { searchModelsByProvider } from '../domains/model-catalog/search-models.ts'
import { listProviderCredentials } from '../domains/credentials/vault-db.ts'
import type { AgentEnv } from '../env.ts'
import type {
  AgentSnapshotResponse,
  ChatDiagnostics,
  DeferredCallView,
  HistoryQuery,
  IngestEventRequest,
  IngestEventResponse,
  NotificationPage,
  NotificationQuery,
  NotificationRead,
  ResolveDeferredCallRequest,
  ResolveDeferredCallResponse,
  SetMainAgentRequest,
  SendMessageRequest,
  SendMessageResponse,
  SubmissionResponse,
  MemoryPage,
  MemoryReport,
  WorkspaceMemoryMutation,
  WorkspaceMemoryPage,
  WorkspaceMemoryQuery,
  WorkspaceMemoryMutationResult,
  WorkspaceMemorySourceOpen,
  WorkspaceMemorySourceOpenResult,
  WorkStartRequest,
  WorkScheduleCreateRequest,
  WorkScheduleControlRequest,
  WorkScheduleView,
  WorkspaceWorkSummary,
  WorkspaceFileListQuery,
  WorkspaceFileUploadRequest,
  WorkspaceFileDeleteRequest,
  WorkspaceDmImportRequest,
  WorkspaceFileView,
  WorkspaceFileDownload,
  WorkProgressView,
  WorkView,
  WorkAnswerRequest,
  WorkApprovalDecisionRequest,
  WorkControlRequest,
  WorkFollowUpRequest,
  MemoryQuery,
  ScheduledTaskPage,
  ScheduledTaskQuery,
  AgentStatus,
  AgentSummary,
  ConfigVersion,
  ConfigWriteResult,
  AgentPresetSummary,
  AvatarChoice,
  ApplyAgentPresetRequest,
  ApplyAgentPresetResult,
  CreateAgentFromPresetRequest,
  CreateAgentRequest,
  RenameAgentRequest,
  RollbackConfigRequest,
  SeedResult,
  UpdateConfigRequest,
  ConsistencyReport,
  AgentCatalog,
  ProviderCatalog,
  ProviderSearchSetting,
  ReviewFinding,
  ReviewFindingsRequest,
  ReviewRun,
  ReviewSessionRequest,
  ReviewSessionState,
  ReviewSettings,
  ReviewSummary,
  ReviewSessionKey,
  ReviewStep,
  ReviewStepResult,
  ChangeWorkspaceMembersRequest,
  CreateWorkspaceRequest,
  UpdateWorkspaceRequest,
  WorkspaceHistoryPage,
  WorkspaceHistoryQuery,
  WorkspaceLifecycleRequest,
  WorkspaceListFilter,
  WorkspaceDiscoveryPage,
  WorkspaceDiscoveryQuery,
  WorkspaceOverview,
  WorkspaceStatusView,
  HandoffDestination,
  HandoffView,
  HandoffUpdateRequest,
  HandoffConfirmRequest,
  HandoffDismissRequest,
  HandoffRetryRequest,
  WorkspaceMarkReadRequest,
  WorkspaceReadPosition,
  WorkspaceRetryRequest,
  WorkspaceRetryResponse,
  WorkspaceSendRequest,
  SetWorkspaceMemberParticipationRequest,
  WorkspaceSendResponse,
  WorkspaceStopRequest,
  WorkspaceStopResponse,
  WorkspaceSubscribeOptions,
  WorkspaceSummary,
  WorkspaceView,
} from '../protocol.ts'
import { reconcileAgents } from '../usecases/reconcile.ts'
import { migrateAgentSettings } from '../usecases/settings-migration.ts'
import { aggregateUsage } from '../usecases/usage-sync.ts'
import { readUsage } from '../domains/registry/usage.ts'
import { AuditQuerySchema } from '../protocol/validation/audit.ts'
import { UsageQuerySchema } from '../protocol/validation/usage.ts'
import type { UsageQuery, AuditQuery } from '../protocol.ts'
import { readAudit } from '../domains/registry/audit.ts'
import { managementDb } from '../domains/registry/db.ts'
import type { AgentUse } from '../domains/registry/lifecycle-rules.ts'
import { admitAgent } from '../domains/registry/registry.ts'
import { MEMORY_AGENT_NAME } from '../domains/memory/jobs.ts'
import { memoryDb, readableScopes } from '../domains/memory/store/db.ts'
import { listMemoryReports } from '../domains/memory/store/job-results.ts'
import { listMemories } from '../domains/memory/store/records-db.ts'
import {
  listWorkspaceMemoryViews,
  mutateWorkspaceMemory,
  openWorkspaceMemorySource,
} from '../domains/memory/workspace-memory.ts'
import { createAgentModels } from '../domains/model-catalog/models.ts'
import { agentTools } from '../domains/capabilities/index.ts'
import { defaultToolPolicy } from '../domains/agent/runtime/tool-permissions.ts'
import { standardToolPolicy } from '../domains/registry/config.ts'
import { listAgentPresets as catalogAgentPresets } from '../domains/registry/presets/index.ts'
import * as flows from '../domains/registry/agents.ts'
import * as presetFlows from '../usecases/presets.ts'
import type { ManagementCall } from '../domains/registry/call.ts'
import { seed, seedProviders } from '../usecases/seed.ts'
import * as workspaceFlows from '../domains/workspaces/workspaces.ts'
import {
  discoverWorkspaces,
  workspaceOverview,
  workspaceStatus,
} from '../domains/workspaces/discovery.ts'
import * as handoffFlows from '../domains/workspaces/handoff.ts'
import * as workFlows from '../domains/workspaces/work/flow.ts'
import * as lifecycle from '../domains/registry/lifecycle.ts'
import { purgeAgents } from '../usecases/purge.ts'
import { checkConsistency, consistencyReport } from '../usecases/consistency.ts'
import { installationId } from '../domains/registry/settings.ts'
import {
  CreateAgentSchema,
  UpdateConfigSchema,
  RollbackConfigSchema,
  ListFilterSchema,
  SetMainAgentSchema,
  HistoryPageSchema,
  RenameAgentSchema,
  SetAgentAvatarSchema,
  parseAgentId,
  parseAgentRef,
} from '../protocol/validation/agents.ts'
import {
  HistoryQuerySchema,
  parseIngestEvent,
  parseResolveDeferredCall,
} from '../protocol/validation/chat.ts'
import { WorkspaceIdSchema, ProviderIdSchema, parseInput } from '../protocol/validation/common.ts'
import { ExtensionPageSchema } from '../protocol/validation/extensions.ts'
import {
  WorkspaceFileListQuerySchema,
  WorkspaceFileUploadSchema,
  WorkspaceFileDeleteSchema,
  WorkspaceDmImportSchema,
} from '../protocol/validation/files.ts'
import {
  HandoffKeySchema,
  HandoffUpdateRequestSchema,
  HandoffConfirmRequestSchema,
  HandoffDismissRequestSchema,
  HandoffRetryRequestSchema,
} from '../protocol/validation/handoffs.ts'
import {
  MemoryQuerySchema,
  WorkspaceMemoryQuerySchema,
  WorkspaceMemoryMutationSchema,
  WorkspaceMemorySourceOpenSchema,
} from '../protocol/validation/memory.ts'
import {
  NotificationQuerySchema,
  NotificationReadSchema,
} from '../protocol/validation/notifications.ts'
import {
  ApplyAgentPresetSchema,
  CreateAgentFromPresetSchema,
} from '../protocol/validation/presets.ts'
import { ScheduledTaskQuerySchema } from '../protocol/validation/schedules.ts'
import {
  WorkStartSchema,
  WorkScheduleCreateSchema,
  WorkScheduleControlSchema,
  WorkAnswerSchema,
  WorkApprovalDecisionSchema,
  WorkControlSchema,
  WorkFollowUpSchema,
} from '../protocol/validation/work.ts'
import {
  CreateWorkspaceSchema,
  ChangeWorkspaceMembersSchema,
  UpdateWorkspaceSchema,
  WorkspaceHistoryQuerySchema,
  WorkspaceLifecycleSchema,
  SetWorkspaceMemberParticipationSchema,
  WorkspaceListFilterSchema,
  WorkspaceDiscoveryQuerySchema,
  WorkspaceMarkReadSchema,
  WorkspaceRetrySchema,
  WorkspaceSendSchema,
  WorkspaceStopSchema,
  WorkspaceSubscribeSchema,
  parseWorkspaceId,
} from '../protocol/validation/workspaces.ts'

export { AgentObject as Agent } from './durable-object.ts'
export { SettingsMigration } from '../usecases/settings-migration.ts'

export default class AgentService extends WorkerEntrypoint<AgentEnv> implements AgentServiceRpc {
  override async fetch(_request: Request): Promise<Response> {
    return new Response('Use a Cloudflare RPC service binding.', { status: 404 })
  }

  override async scheduled(controller: ScheduledController): Promise<void> {
    if (controller.cron !== DAILY_MAINTENANCE_CRON) return
    try {
      const result = await reconcileAgents(
        {
          env: this.env,
          db: managementDb(this.env.MANAGEMENT_DB),
          models: createAgentModels(),
          source: 'system',
          now: controller.scheduledTime,
        },
        async (agentId) => {
          await syncSyncedMcpServersToAgent(
            { ...this.#systemCall(), now: controller.scheduledTime },
            this.env.CREDENTIAL_KEK_V1,
            agentId,
          )
        },
      )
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
      await reconcileSyncedMcpFleet(
        { ...this.#systemCall(), now: controller.scheduledTime },
        this.env.CREDENTIAL_KEK_V1,
      )
    } catch {
      console.error('MCP recovery failed')
    }
    await this.env.AGENTS.getByName(MEMORY_AGENT_NAME).consolidate(controller.scheduledTime)
  }

  async #agent(agentId: string, use: AgentUse) {
    const objectName = await admitAgent(
      managementDb(this.env.MANAGEMENT_DB),
      parseAgentId(agentId),
      use,
    )
    return this.env.AGENTS.getByName(objectName)
  }

  async mcpManage(input: unknown) {
    return manageMcp(this.#call(), this.env.CREDENTIAL_KEK_V1, this.env.KODAMA_UI_ORIGIN, input)
  }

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

  #systemCall(): ManagementCall {
    return {
      env: this.env,
      db: managementDb(this.env.MANAGEMENT_DB),
      models: createAgentModels(),
      source: 'system',
      now: Date.now(),
    }
  }

  #call(): ManagementCall {
    return { ...this.#systemCall(), source: 'operator' }
  }

  async attention(agentId: string) {
    const agent = await this.#agent(agentId, 'read')
    using result = await agent.attention()
    return Array.from(result)
  }

  async deferredCalls(agentId: string): Promise<DeferredCallView[]> {
    const agent = await this.#agent(agentId, 'read')
    using result = await agent.deferredCalls()
    return Array.from(result)
  }

  async pendingApprovals(agentId: string, page: { cursor?: string; limit?: number } = {}) {
    const input = parseInput(ExtensionPageSchema, page)
    const agent = await this.#agent(agentId, 'read')
    using result = await agent.pendingApprovals(input)
    return {
      calls: result.calls,
      decisions: result.decisions,
      ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
    }
  }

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

  async audit(request: AuditQuery) {
    const call = this.#call()
    return readAudit(call.db, parseInput(AuditQuerySchema, request))
  }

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
    const searchModels = searchModelsByProvider()
    const stored = await listProviderSearchModels(call.db)
    const active = (await listProviderCredentials(call.db))
      .filter((credential) => credential.status === 'active')
      .map((credential) => credential.provider)
    const connected = new Set(active)
    const withModels = providers.filter((entry) => entry.modelCount > 0).map((entry) => entry.id)
    const fallback = withModels.filter((id) => connected.has(id)).sort()
    const preferred = this.env.DEFAULT_MODEL_PROVIDER
    return {
      providers: providers.map((entry) => {
        const choices = searchModels.get(entry.id)
        if (!choices) return entry
        return { ...entry, searchModels: choices, searchModel: stored.get(entry.id) ?? null }
      }),
      defaultProvider: connected.has(preferred) ? preferred : (fallback[0] ?? null),
    }
  }

  async reviewSession(request: ReviewSessionRequest): Promise<ReviewSessionState> {
    const input = parseInput(ReviewSessionSchema, request)
    return this.env.AGENTS.getByName(reviewSessionObjectName(input)).reviewSession(input)
  }

  async reviewSettings(): Promise<ReviewSettings> {
    return reviews.reviewSettings(this.#call().db)
  }

  async setReviewSettings(request: ReviewSettings): Promise<ReviewSettings> {
    return reviews.setReviewSettings(this.#call(), request)
  }

  async reviewStep(key: ReviewSessionKey, input: ReviewStep): Promise<ReviewStepResult> {
    parseInput(ReviewSessionSchema, { ...key, op: 'read' })
    return this.env.AGENTS.getByName(reviewSessionObjectName(key)).reviewStep(key, input)
  }

  async listReviews(): Promise<ReviewSummary[]> {
    return reviews.listReviews(managementDb(this.env.MANAGEMENT_DB))
  }

  async reviewFindings(request: ReviewFindingsRequest): Promise<ReviewFinding[] | null> {
    return reviews.reviewFindings(managementDb(this.env.MANAGEMENT_DB), request)
  }

  async recordReview(request: ReviewRun): Promise<void> {
    return reviews.recordReview(this.#systemCall(), request)
  }

  /** Save or clear the model native web_search uses for one provider. */
  async setProviderSearchModel(request: unknown): Promise<ProviderSearchSetting> {
    return writeProviderSearchModel(this.#call().db, request)
  }

  /**
   * The registered optional tools and the installed models of the providers with an active
   * credential, for settings editors.
   */
  async catalog(): Promise<AgentCatalog> {
    const db = this.#call().db
    const [credentials, mcpToolRows] = await Promise.all([
      listProviderCredentials(db),
      listMcpToolNames(db),
    ])
    const usable = new Set(
      credentials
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
      mcpTools: Object.fromEntries(
        mcpToolRows.map((row) => [
          row.modelName,
          { serverName: row.serverName, remoteName: row.remoteName },
        ]),
      ),
    }
  }

  async consistencyReport(): Promise<ConsistencyReport | undefined> {
    return consistencyReport(this.#call())
  }

  async checkConsistency(): Promise<ConsistencyReport> {
    return checkConsistency({ ...this.#call(), env: this.env })
  }

  async getInstallationId(): Promise<string> {
    const call = this.#call()
    return installationId(call.db, call.now)
  }

  async seed(): Promise<SeedResult> {
    const call = this.#call()
    const result = await seed(call)
    try {
      const activeAgents = await flows.listAgents(call, { kind: 'working', status: 'active' })
      for (const agent of activeAgents) {
        await syncSyncedMcpServersToAgent(call, this.env.CREDENTIAL_KEK_V1, agent.agentId)
      }
    } catch {
      // Seed itself committed; reconcile or operator sync can apply pending assignments later.
    }
    return result
  }

  async seedProviders(): Promise<string[]> {
    return seedProviders(this.env)
  }

  async createAgent(request: CreateAgentRequest): Promise<AgentSummary> {
    const call = this.#call()
    const input = parseInput(CreateAgentSchema, request)
    const created = await flows.createAgent(call, {
      requestId: input.requestId,
      displayName: input.displayName,
      ...(input.slug === undefined ? {} : { slug: input.slug }),
      ...(input.avatar === undefined ? {} : { avatar: input.avatar }),
      ...(input.settings === undefined ? {} : { settings: input.settings }),
    })
    if (created.status === 'active') {
      const synced = await syncSyncedMcpServersToAgent(
        call,
        this.env.CREDENTIAL_KEK_V1,
        created.agentId,
      )
      if (synced) return flows.getAgent(call, created.agentId)
    }
    return created
  }

  async listAgentPresets(): Promise<AgentPresetSummary[]> {
    return catalogAgentPresets()
  }

  async createAgentFromPreset(request: CreateAgentFromPresetRequest): Promise<AgentSummary> {
    const call = this.#call()
    const input = parseInput(CreateAgentFromPresetSchema, request)
    const created = await presetFlows.createAgentFromPreset(call, this.env, input)
    if (created.status === 'active') {
      const synced = await syncSyncedMcpServersToAgent(
        call,
        this.env.CREDENTIAL_KEK_V1,
        created.agentId,
      )
      if (synced) return flows.getAgent(call, created.agentId)
    }
    return created
  }

  async applyAgentPreset(
    agentId: string,
    request: ApplyAgentPresetRequest,
  ): Promise<ApplyAgentPresetResult> {
    const call = this.#call()
    const id = parseAgentId(agentId)
    const input = parseInput(ApplyAgentPresetSchema, request)
    return presetFlows.applyAgentPreset(call, this.env, id, input)
  }

  async listAgents(
    filter: { kind?: 'working' | 'dedicated'; status?: AgentStatus } = {},
  ): Promise<AgentSummary[]> {
    return flows.listAgents(this.#call(), parseInput(ListFilterSchema, filter))
  }

  async getMainAgent() {
    return flows.mainAgent(this.#call())
  }

  async setMainAgent(request: SetMainAgentRequest) {
    return flows.reassignMainAgent(this.#call(), parseInput(SetMainAgentSchema, request))
  }

  async getAgent(agentId: string): Promise<AgentSummary> {
    return flows.getAgent(this.#call(), parseAgentId(agentId))
  }

  async resolveAgent(ref: string): Promise<AgentSummary> {
    return flows.resolveAgent(this.#call(), parseAgentRef(ref))
  }

  async renameAgent(agentId: string, change: RenameAgentRequest): Promise<AgentSummary> {
    return flows.renameAgent(
      this.#call(),
      parseAgentId(agentId),
      parseInput(RenameAgentSchema, change),
    )
  }

  async setAgentAvatar(agentId: string, avatar: AvatarChoice | null): Promise<AgentSummary> {
    return flows.setAgentAvatar(
      this.#call(),
      parseAgentId(agentId),
      parseInput(SetAgentAvatarSchema, avatar),
    )
  }

  async pauseAgent(agentId: string): Promise<AgentSummary> {
    return lifecycle.pauseAgent(this.#call(), parseAgentId(agentId))
  }

  async resumeAgent(agentId: string): Promise<AgentSummary> {
    const call = this.#call()
    const id = parseAgentId(agentId)
    const resumed = await lifecycle.resumeAgent(call, id)
    if (resumed.status === 'active') {
      const synced = await syncSyncedMcpServersToAgent(call, this.env.CREDENTIAL_KEK_V1, id)
      if (synced) return flows.getAgent(call, id)
    }
    return resumed
  }

  async archiveAgent(agentId: string): Promise<AgentSummary> {
    return lifecycle.archiveAgent(this.#call(), parseAgentId(agentId))
  }

  async restoreAgent(agentId: string): Promise<AgentSummary> {
    const call = this.#call()
    const id = parseAgentId(agentId)
    const restored = await lifecycle.restoreAgent(call, id)
    if (restored.status !== 'active') return restored
    try {
      const delivery = await migrateAgentSettings({ ...call, source: 'system' }, id)
      if (delivery === 'failed') console.warn(`Restored ${id} with a pending settings version`)
    } catch (error) {
      console.warn(`Settings migration failed after restoring ${id}`, safeFailure(error))
    }
    await syncSyncedMcpServersToAgent(call, this.env.CREDENTIAL_KEK_V1, id)
    return flows.getAgent(call, id)
  }

  async deleteAgent(agentId: string): Promise<AgentSummary> {
    return lifecycle.deleteAgent(this.#call(), parseAgentId(agentId))
  }

  async listWorkspaces(filter: WorkspaceListFilter = {}): Promise<WorkspaceSummary[]> {
    return workspaceFlows.listWorkspaces(
      this.#call(),
      parseInput(WorkspaceListFilterSchema, filter),
    )
  }

  async getWorkspace(workspaceId: string): Promise<WorkspaceView> {
    return workspaceFlows.getWorkspace(this.#call(), parseWorkspaceId(workspaceId))
  }

  async listWorkspaceFiles(
    workspaceId: string,
    query: WorkspaceFileListQuery = {},
  ): Promise<WorkspaceFileView[]> {
    return this.env.AGENTS.getByName(
      workspaceObjectName(parseWorkspaceId(workspaceId)),
    ).workspaceFiles(parseInput(WorkspaceFileListQuerySchema, query))
  }

  async listWorkspaceWorkFiles(workspaceId: string, workId: string): Promise<WorkspaceFileView[]> {
    return this.env.AGENTS.getByName(
      workspaceObjectName(parseWorkspaceId(workspaceId)),
    ).workspaceWorkFiles(parseInput(v.pipe(v.string(), v.minLength(1), v.maxLength(200)), workId))
  }

  async uploadWorkspaceFile(
    workspaceId: string,
    request: WorkspaceFileUploadRequest,
  ): Promise<WorkspaceFileView> {
    return this.env.AGENTS.getByName(
      workspaceObjectName(parseWorkspaceId(workspaceId)),
    ).workspaceUploadFile(parseInput(WorkspaceFileUploadSchema, request))
  }

  async workspaceFile(workspaceId: string, fileId: string): Promise<WorkspaceFileView> {
    return this.env.AGENTS.getByName(
      workspaceObjectName(parseWorkspaceId(workspaceId)),
    ).workspaceFile(parseInput(v.pipe(v.string(), v.minLength(1), v.maxLength(200)), fileId))
  }

  async downloadWorkspaceFile(workspaceId: string, fileId: string): Promise<WorkspaceFileDownload> {
    return this.env.AGENTS.getByName(
      workspaceObjectName(parseWorkspaceId(workspaceId)),
    ).workspaceDownloadFile(
      parseInput(v.pipe(v.string(), v.minLength(1), v.maxLength(200)), fileId),
    )
  }

  async deleteWorkspaceFile(
    workspaceId: string,
    request: WorkspaceFileDeleteRequest,
  ): Promise<void> {
    return this.env.AGENTS.getByName(
      workspaceObjectName(parseWorkspaceId(workspaceId)),
    ).workspaceDeleteFile(parseInput(WorkspaceFileDeleteSchema, request))
  }

  async importWorkspaceDmArtifact(
    workspaceId: string,
    request: WorkspaceDmImportRequest,
  ): Promise<WorkspaceFileView> {
    return this.env.AGENTS.getByName(
      workspaceObjectName(parseWorkspaceId(workspaceId)),
    ).workspaceImportDmArtifact(parseInput(WorkspaceDmImportSchema, request))
  }

  async discoverWorkspaces(query: WorkspaceDiscoveryQuery = {}): Promise<WorkspaceDiscoveryPage> {
    return discoverWorkspaces(
      this.env,
      this.#call().db,
      parseInput(WorkspaceDiscoveryQuerySchema, query),
    )
  }

  async workspaceOverview(workspaceId: string): Promise<WorkspaceOverview> {
    return workspaceOverview(this.env, this.#call().db, parseWorkspaceId(workspaceId))
  }

  async workspaceStatus(workspaceId: string): Promise<WorkspaceStatusView> {
    return workspaceStatus(this.env, this.#call().db, parseWorkspaceId(workspaceId))
  }

  async handoffDestination(workspaceId: string): Promise<HandoffDestination | null> {
    return handoffFlows.handoffDestination(this.#call().db, parseWorkspaceId(workspaceId))
  }

  async startWork(request: WorkStartRequest): Promise<WorkView> {
    return workFlows.startWork(this.#call(), parseInput(WorkStartSchema, request))
  }

  async readWork(workspaceId: string, workId: string): Promise<WorkView> {
    return workFlows.readWork(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(v.pipe(v.string(), v.minLength(1), v.maxLength(200)), workId),
    )
  }

  async createWorkSchedule(request: WorkScheduleCreateRequest): Promise<WorkScheduleView> {
    const input = parseInput(WorkScheduleCreateSchema, request)
    return this.env.AGENTS.getByName(
      workspaceObjectName(input.workspaceId),
    ).workspaceCreateWorkSchedule(input)
  }

  async listWorkSchedules(workspaceId: string): Promise<WorkScheduleView[]> {
    return this.env.AGENTS.getByName(
      workspaceObjectName(parseWorkspaceId(workspaceId)),
    ).workspaceWorkSchedules()
  }

  async controlWorkSchedule(
    workspaceId: string,
    scheduleId: string,
    request: WorkScheduleControlRequest,
  ): Promise<WorkScheduleView> {
    return this.env.AGENTS.getByName(
      workspaceObjectName(parseWorkspaceId(workspaceId)),
    ).workspaceControlWorkSchedule(
      parseInput(v.pipe(v.string(), v.minLength(1), v.maxLength(200)), scheduleId),
      parseInput(WorkScheduleControlSchema, request),
    )
  }

  async listWorks(workspaceId: string): Promise<WorkspaceWorkSummary[]> {
    return workFlows.listWorks(this.#call(), parseWorkspaceId(workspaceId))
  }

  async workProgress(workspaceId: string, workId: string): Promise<WorkProgressView> {
    return workFlows.workProgress(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(v.pipe(v.string(), v.minLength(1), v.maxLength(200)), workId),
    )
  }

  async followUpWork(
    workspaceId: string,
    workId: string,
    request: WorkFollowUpRequest,
  ): Promise<WorkView> {
    return workFlows.followUpWork(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(v.pipe(v.string(), v.minLength(1), v.maxLength(200)), workId),
      parseInput(WorkFollowUpSchema, request),
    )
  }

  async pauseWork(
    workspaceId: string,
    workId: string,
    request: WorkControlRequest,
  ): Promise<WorkView> {
    return workFlows.pauseWork(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(v.pipe(v.string(), v.minLength(1), v.maxLength(200)), workId),
      parseInput(WorkControlSchema, request),
    )
  }

  async resumeWork(
    workspaceId: string,
    workId: string,
    request: WorkControlRequest,
  ): Promise<WorkView> {
    return workFlows.resumeWork(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(v.pipe(v.string(), v.minLength(1), v.maxLength(200)), workId),
      parseInput(WorkControlSchema, request),
    )
  }

  async stopWork(
    workspaceId: string,
    workId: string,
    request: WorkControlRequest,
  ): Promise<WorkView> {
    return workFlows.stopWork(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(v.pipe(v.string(), v.minLength(1), v.maxLength(200)), workId),
      parseInput(WorkControlSchema, request),
    )
  }

  async retryWork(
    workspaceId: string,
    workId: string,
    request: WorkControlRequest,
  ): Promise<WorkView> {
    return workFlows.retryWork(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(v.pipe(v.string(), v.minLength(1), v.maxLength(200)), workId),
      parseInput(WorkControlSchema, request),
    )
  }

  async workDeferredCalls(workspaceId: string, workId: string) {
    return workFlows.workDeferredCalls(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(v.pipe(v.string(), v.minLength(1), v.maxLength(200)), workId),
    )
  }

  async resolveWorkApproval(
    workspaceId: string,
    workId: string,
    request: WorkApprovalDecisionRequest,
  ): Promise<ResolveDeferredCallResponse> {
    return workFlows.resolveWorkApproval(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(v.pipe(v.string(), v.minLength(1), v.maxLength(200)), workId),
      parseInput(WorkApprovalDecisionSchema, request),
    )
  }

  async answerWork(
    workspaceId: string,
    workId: string,
    request: WorkAnswerRequest,
  ): Promise<ResolveDeferredCallResponse> {
    return workFlows.answerWork(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(v.pipe(v.string(), v.minLength(1), v.maxLength(200)), workId),
      parseInput(WorkAnswerSchema, request),
    )
  }

  async getHandoff(handoffKey: string): Promise<HandoffView> {
    return handoffFlows.getHandoffView(this.#call().db, parseInput(HandoffKeySchema, handoffKey))
  }

  async workspaceHandoffReceipts(
    sourceAgentId: string,
    sourceRequestId: string,
  ): Promise<HandoffView[]> {
    return handoffFlows.handoffReceipts(
      this.#call().db,
      parseAgentId(sourceAgentId),
      parseInput(v.pipe(v.string(), v.minLength(1), v.maxLength(200)), sourceRequestId),
    )
  }

  async workspaceHandoffReceiptsForRequests(
    sourceAgentId: string,
    requestIds: readonly string[],
  ): Promise<HandoffView[]> {
    const ids = parseInput(
      v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(200))), v.maxLength(200)),
      requestIds,
    )
    return handoffFlows.handoffReceiptsForRequests(
      this.#call().db,
      parseAgentId(sourceAgentId),
      ids,
    )
  }

  async updateHandoff(handoffKey: string, request: HandoffUpdateRequest): Promise<HandoffView> {
    return handoffFlows.updateHandoffProposal(
      this.#call(),
      parseInput(HandoffKeySchema, handoffKey),
      parseInput(HandoffUpdateRequestSchema, request),
    )
  }

  async confirmHandoff(
    handoffKey: string,
    request: HandoffConfirmRequest = {},
  ): Promise<HandoffView> {
    return handoffFlows.confirmHandoff(
      this.#call(),
      parseInput(HandoffKeySchema, handoffKey),
      parseInput(HandoffConfirmRequestSchema, request),
    )
  }

  async dismissHandoff(
    handoffKey: string,
    request: HandoffDismissRequest = {},
  ): Promise<HandoffView> {
    return handoffFlows.dismissHandoff(
      this.#call(),
      parseInput(HandoffKeySchema, handoffKey),
      parseInput(HandoffDismissRequestSchema, request),
    )
  }

  async retryHandoff(handoffKey: string, request: HandoffRetryRequest = {}): Promise<HandoffView> {
    return handoffFlows.retryHandoff(
      this.#call(),
      parseInput(HandoffKeySchema, handoffKey),
      parseInput(HandoffRetryRequestSchema, request),
    )
  }

  async createWorkspace(request: CreateWorkspaceRequest): Promise<WorkspaceView> {
    return workspaceFlows.createWorkspace(this.#call(), parseInput(CreateWorkspaceSchema, request))
  }

  async updateWorkspace(
    workspaceId: string,
    request: UpdateWorkspaceRequest,
  ): Promise<WorkspaceView> {
    return workspaceFlows.updateWorkspace(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(UpdateWorkspaceSchema, request),
    )
  }

  async changeWorkspaceMembers(
    workspaceId: string,
    request: ChangeWorkspaceMembersRequest,
  ): Promise<WorkspaceView> {
    return workspaceFlows.changeWorkspaceMembers(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(ChangeWorkspaceMembersSchema, request),
    )
  }

  async setWorkspaceMemberParticipation(
    workspaceId: string,
    request: SetWorkspaceMemberParticipationRequest,
  ): Promise<WorkspaceView> {
    return workspaceFlows.setWorkspaceMemberParticipation(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(SetWorkspaceMemberParticipationSchema, request),
    )
  }

  async archiveWorkspace(
    workspaceId: string,
    request: WorkspaceLifecycleRequest,
  ): Promise<WorkspaceView> {
    return workspaceFlows.archiveWorkspace(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(WorkspaceLifecycleSchema, request),
    )
  }

  async restoreWorkspace(
    workspaceId: string,
    request: WorkspaceLifecycleRequest,
  ): Promise<WorkspaceView> {
    return workspaceFlows.restoreWorkspace(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(WorkspaceLifecycleSchema, request),
    )
  }

  async workspaceTimeline(
    workspaceId: string,
    query: WorkspaceHistoryQuery = {},
  ): Promise<WorkspaceHistoryPage> {
    return workspaceFlows.workspaceTimeline(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(WorkspaceHistoryQuerySchema, query),
    )
  }

  async sendWorkspaceMessage(
    workspaceId: string,
    request: WorkspaceSendRequest,
  ): Promise<WorkspaceSendResponse> {
    return workspaceFlows.sendWorkspaceMessage(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(WorkspaceSendSchema, request),
    )
  }

  async stopWorkspace(
    workspaceId: string,
    request: WorkspaceStopRequest = {},
  ): Promise<WorkspaceStopResponse> {
    return workspaceFlows.stopWorkspace(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(WorkspaceStopSchema, request),
    )
  }

  async retryWorkspaceTurn(
    workspaceId: string,
    request: WorkspaceRetryRequest,
  ): Promise<WorkspaceRetryResponse> {
    return workspaceFlows.retryWorkspaceTurn(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(WorkspaceRetrySchema, request),
    )
  }

  async subscribeWorkspaceDirectory(): Promise<ReadableStream<Uint8Array>> {
    return workspaceFlows.subscribeWorkspaceDirectory(this.#call())
  }

  async subscribeWorkspace(
    workspaceId: string,
    options: WorkspaceSubscribeOptions = {},
  ): Promise<ReadableStream<Uint8Array>> {
    return workspaceFlows.subscribeWorkspace(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(WorkspaceSubscribeSchema, options),
    )
  }

  async markWorkspaceRead(
    workspaceId: string,
    request: WorkspaceMarkReadRequest,
  ): Promise<WorkspaceReadPosition> {
    return workspaceFlows.markWorkspaceRead(
      this.#call(),
      parseWorkspaceId(workspaceId),
      parseInput(WorkspaceMarkReadSchema, request),
    )
  }

  async getConfig(agentId: string): Promise<ConfigVersion> {
    return flows.getConfig(this.#call(), parseAgentId(agentId))
  }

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

  async putCredential(request: unknown) {
    return credentialFlows.credentialRpc(async () =>
      credentialFlows.putCredential(this.#call(), this.env, request),
    )
  }

  /**
   * Start signing in with a provider subscription: the address to open, and a sealed login to
   * pass back with the address or code the browser ends on.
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
              expectedCredentialId: v.optional(v.nullable(v.string())),
            }),
            request,
          )
    return credentialFlows.credentialRpc(async () =>
      startSubscriptionLogin(this.#call(), this.env, input.provider, input),
    )
  }

  async finishSubscriptionLogin(request: unknown) {
    return credentialFlows.credentialRpc(async () =>
      finishSubscriptionLogin(this.#call(), this.env, request),
    )
  }

  async listCredentials() {
    return credentialFlows.credentialRpc(async () => credentialFlows.listCredentials(this.#call()))
  }

  async credentialCoverage(credentialId: string) {
    return credentialFlows.credentialRpc(async () =>
      credentialFlows.credentialCoverage(this.#call(), credentialId),
    )
  }

  async revokeCredential(credentialId: string) {
    return credentialFlows.credentialRpc(async () =>
      credentialFlows.revokeCredential(this.#call(), credentialId),
    )
  }

  async revokeReviewedCredential(credentialId: string, reviewedAgents: string[]) {
    return credentialFlows.credentialRpc(async () =>
      credentialFlows.revokeReviewedCredential(this.#call(), credentialId, reviewedAgents),
    )
  }

  async uploadArtifact(agentId: string, input: ArtifactUpload): Promise<ArtifactMetadata> {
    using result = await (await this.#agent(agentId, 'chat')).uploadArtifact(input)
    const { artifactId, filename, mediaType, size, createdAt, expiresAt } = result
    return { artifactId, filename, mediaType, size, createdAt, expiresAt }
  }

  async listArtifacts(
    agentId: string,
    page: { cursor?: string; limit?: number } = {},
  ): Promise<ArtifactMetadata[]> {
    using result = await (await this.#agent(agentId, 'read')).listArtifacts(page)
    return Array.from(result)
  }

  async downloadArtifact(
    agentId: string,
    artifactId: string,
  ): Promise<ArtifactMetadata & { bytes: Uint8Array }> {
    using result = await (await this.#agent(agentId, 'read')).downloadArtifact(artifactId)
    const { filename, mediaType, size, createdAt, expiresAt, bytes } = result
    return { artifactId, filename, mediaType, size, createdAt, expiresAt, bytes }
  }

  async deleteArtifact(agentId: string, artifactId: string): Promise<void> {
    return (await this.#agent(agentId, 'read')).deleteArtifact(artifactId)
  }

  async subscribe(agentId: string): Promise<ReadableStream<Uint8Array>> {
    return (await this.#agent(agentId, 'read')).subscribe()
  }

  async earlierHistory(agentId: string, query: HistoryQuery): Promise<string> {
    const input = parseInput(HistoryQuerySchema, query)
    return (await this.#agent(agentId, 'read')).earlierHistory(input)
  }

  async send(agentId: string, message: SendMessageRequest): Promise<ReadableStream<Uint8Array>> {
    return (await this.#agent(agentId, 'chat')).send(message)
  }

  async cancel(agentId: string): Promise<void> {
    return (await this.#agent(agentId, 'read')).cancel()
  }

  async sendHandoffRewrite(
    agentId: string,
    message: SendMessageRequest & Required<Pick<SendMessageRequest, 'handoffRewrite'>>,
  ): Promise<SendMessageResponse> {
    return this.sendMessage(agentId, message)
  }

  async sendAttachedMessage(
    agentId: string,
    message: SendMessageRequest & { attachmentIds: string[] },
  ): Promise<SendMessageResponse> {
    return this.sendMessage(agentId, message)
  }

  async sendMessage(agentId: string, message: SendMessageRequest): Promise<SendMessageResponse> {
    const agent = await this.#agent(agentId, 'chat')
    if (message.sessionMode === 'new') {
      using result = await agent.startSession(message)
      return {
        agentId,
        requestId: message.requestId,
        submissionId: result.submissionId,
        sessionReset: result.sessionReset,
      }
    }
    const submissionId = await agent.sendMessage(message)
    return { agentId, requestId: message.requestId, submissionId }
  }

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

  async notifications(agentId: string, query: NotificationQuery = {}): Promise<NotificationPage> {
    const input = parseInput(NotificationQuerySchema, query)
    using page = await (await this.#agent(agentId, 'read')).notifications(input)
    return {
      notifications: page.notifications,
      ...(page.nextBefore === undefined ? {} : { nextBefore: page.nextBefore }),
    }
  }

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

  async memoryReports(): Promise<MemoryReport[]> {
    return listMemoryReports(memoryDb(this.env.MEMORY_DB))
  }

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

  async workspaceMemories(
    workspaceId: string,
    query: WorkspaceMemoryQuery = {},
  ): Promise<WorkspaceMemoryPage> {
    const input = parseInput(WorkspaceMemoryQuerySchema, query)
    const id = parseInput(WorkspaceIdSchema, workspaceId)
    return listWorkspaceMemoryViews(this.env, id, input)
  }

  async mutateWorkspaceMemory(
    workspaceId: string,
    request: WorkspaceMemoryMutation,
  ): Promise<WorkspaceMemoryMutationResult> {
    const id = parseInput(WorkspaceIdSchema, workspaceId)
    const input = parseInput(WorkspaceMemoryMutationSchema, request)
    return mutateWorkspaceMemory(this.env, id, input)
  }

  async openWorkspaceMemorySource(
    workspaceId: string,
    request: WorkspaceMemorySourceOpen,
  ): Promise<WorkspaceMemorySourceOpenResult> {
    const id = parseInput(WorkspaceIdSchema, workspaceId)
    const input = parseInput(WorkspaceMemorySourceOpenSchema, request)
    return openWorkspaceMemorySource(this.env, id, input.memoryId)
  }

  async unreadNotificationCount(agentId: string): Promise<number> {
    return (await this.#agent(agentId, 'read')).unreadNotificationCount()
  }

  async markAllNotificationsRead(agentId: string): Promise<void> {
    return (await this.#agent(agentId, 'read')).markAllNotificationsRead()
  }

  async readNotification(agentId: string, request: NotificationRead): Promise<boolean> {
    const input = parseInput(NotificationReadSchema, request)
    return (await this.#agent(agentId, 'read')).readNotification(input)
  }

  async diagnostics(agentId: string, submissionId?: number): Promise<ChatDiagnostics> {
    if (submissionId !== undefined && (!Number.isSafeInteger(submissionId) || submissionId < 1))
      throw new TypeError('Invalid submission ID')
    using report = await (await this.#agent(agentId, 'read')).diagnostics(submissionId)
    return {
      agentId,
      truncated: report.truncated,
      failureCounts: report.failureCounts,
      submissions: report.submissions,
      events: report.events,
    }
  }

  async snapshot(agentId: string): Promise<AgentSnapshotResponse> {
    using snapshot = await (await this.#agent(agentId, 'read')).snapshot()
    return { agentId, snapshot }
  }

  async submission(agentId: string, requestId: string): Promise<SubmissionResponse | undefined> {
    using submission = await (await this.#agent(agentId, 'read')).submission(requestId)
    return submission === undefined ? undefined : { agentId, submission }
  }
}
