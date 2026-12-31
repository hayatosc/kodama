import { DurableObject } from 'cloudflare:workers'
import type { AgentEnv } from './env.ts'
import { MEMORY_AGENT_NAME } from './memory/jobs.ts'
import { Agent } from './agent/agent.ts'
import { reviewStep } from './agent/reviewer/step.ts'
import {
  expireReviewWork,
  isReviewSessionObjectName,
  reviewSession,
  reviewSessionObjectName,
  startReviewSession,
} from './agent/review-session.ts'
import { MemoryAgent } from './agent/dedicated/memory/agent.ts'
import { WorkspaceObject } from './agent/workspace/object.ts'
import { WorkObject } from './agent/work/object.ts'
import { WorkspaceDirectoryObject } from './agent/workspace/directory.ts'
import {
  isWorkspaceObjectName,
  WORKSPACE_DIRECTORY_OBJECT_NAME,
} from './lib/workspace-object-name.ts'
import { isWorkObjectName } from './lib/work-object-name.ts'
import type {
  ChangeWorkspaceMembersInput,
  InitializeWorkspaceInput,
  MarkWorkspaceReadInput,
  RetryWorkspaceTurnInput,
  SendWorkspaceMessageInput,
  SetWorkspaceMemberParticipationInput,
  StopWorkspaceInput,
  UpdateWorkspaceInput,
  WorkspaceHistoryInput,
  WorkspaceHistoryState,
  WorkspaceExtractionContext,
  WorkspaceExtractionPage,
  WorkspaceEvidenceSource,
  WorkspaceWorkSource,
  WorkspaceWorkLink,
  WorkspaceWorkReportInput,
  WorkspaceWorkReportResult,
  WorkspaceLifecycleInput,
  WorkspaceSendState,
  WorkspaceState,
  WorkspaceStopState,
  WorkspaceTurnRecord,
} from './agent/workspace/types.ts'
import type {
  ReviewSessionKey,
  ReviewSessionRequest,
  ReviewSessionState,
  ReviewStep,
  ReviewStepResult,
  WorkScheduleCreateRequest,
  WorkScheduleControlRequest,
  WorkScheduleView,
  WorkspaceDmImportRequest,
  WorkspaceFileDeleteRequest,
  WorkspaceFileDownload,
  WorkspaceFileListQuery,
  WorkspaceFileUploadRequest,
  WorkspaceFileView,
} from './protocol.ts'

const DEDICATED_AGENTS: ReadonlyMap<string, typeof Agent> = new Map([
  [MEMORY_AGENT_NAME, MemoryAgent],
])

export class AgentObject extends DurableObject<AgentEnv> {
  readonly #agent: Agent | undefined
  readonly #workspace: WorkspaceObject | undefined
  readonly #directory: WorkspaceDirectoryObject | undefined
  readonly #work: WorkObject | undefined

  constructor(ctx: DurableObjectState, env: AgentEnv) {
    super(ctx, env)
    if (ctx.id.name !== undefined && isReviewSessionObjectName(ctx.id.name)) return
    if (ctx.id.name === WORKSPACE_DIRECTORY_OBJECT_NAME) {
      this.#agent = undefined
      this.#workspace = undefined
      this.#directory = new WorkspaceDirectoryObject(ctx, env)
      this.#work = undefined
      return
    }
    if (ctx.id.name !== undefined && isWorkspaceObjectName(ctx.id.name)) {
      this.#agent = undefined
      this.#workspace = new WorkspaceObject(ctx, env)
      this.#directory = undefined
      this.#work = undefined
      return
    }
    if (ctx.id.name !== undefined && isWorkObjectName(ctx.id.name)) {
      this.#agent = undefined
      this.#workspace = undefined
      this.#directory = undefined
      this.#work = new WorkObject(ctx, env)
      return
    }
    const Dedicated = ctx.id.name === undefined ? undefined : DEDICATED_AGENTS.get(ctx.id.name)
    this.#agent = Dedicated === undefined ? new Agent(ctx, env) : new Dedicated(ctx, env)
    this.#workspace = undefined
    this.#directory = undefined
    this.#work = undefined
  }

  #requireAgent(): Agent {
    if (this.#agent === undefined) {
      throw new Error('object_role_mismatch: agent command on workspace object')
    }
    return this.#agent
  }

  #requireRuntime(): Agent {
    if (this.#agent !== undefined) return this.#agent
    if (this.#work !== undefined) return this.#work
    throw new Error('object_role_mismatch: runtime command on non-agent object')
  }

  #requireWorkspace(): WorkspaceObject {
    if (this.#workspace === undefined) {
      throw new Error('object_role_mismatch: workspace command on agent object')
    }
    return this.#workspace
  }

  #requireDirectory(): WorkspaceDirectoryObject {
    if (this.#directory === undefined) {
      throw new Error('object_role_mismatch: workspace directory command on non-directory object')
    }
    return this.#directory
  }

  override async alarm(): Promise<void> {
    if (this.ctx.id.name && isReviewSessionObjectName(this.ctx.id.name))
      return expireReviewWork(this.ctx.storage)
    if (this.#directory !== undefined) return
    if (this.#workspace !== undefined) {
      await this.#workspace.alarm()
      return
    }
    if (this.#work !== undefined) {
      await this.#work.alarm()
      return
    }
    await this.#requireAgent().alarm()
  }

  async reviewStep(key: ReviewSessionKey, input: ReviewStep): Promise<ReviewStepResult> {
    if (this.ctx.id.name !== reviewSessionObjectName(key)) throw new Error('object_role_mismatch')
    return reviewStep(this.ctx.storage, this.env, key, input)
  }

  async reviewSession(request: ReviewSessionRequest): Promise<ReviewSessionState> {
    if (this.ctx.id.name !== reviewSessionObjectName(request)) {
      throw new Error('object_role_mismatch: review command on wrong object')
    }
    if (request.op === 'start') return startReviewSession(this.ctx.storage.kv, this.env, request)
    return reviewSession(this.ctx.storage.kv, request)
  }

  startWork(...args: Parameters<WorkObject['startWork']>): ReturnType<WorkObject['startWork']> {
    if (this.#work === undefined)
      throw new Error('object_role_mismatch: work command on non-work object')
    return this.#work.startWork(...args)
  }

  followUpWork(
    ...args: Parameters<WorkObject['followUpWork']>
  ): ReturnType<WorkObject['followUpWork']> {
    if (!this.#work) throw new Error('object_role_mismatch')
    return this.#work.followUpWork(...args)
  }

  pauseWork(...args: Parameters<WorkObject['pauseWork']>): ReturnType<WorkObject['pauseWork']> {
    if (!this.#work) throw new Error('object_role_mismatch')
    return this.#work.pauseWork(...args)
  }

  resumeWork(...args: Parameters<WorkObject['resumeWork']>): ReturnType<WorkObject['resumeWork']> {
    if (!this.#work) throw new Error('object_role_mismatch')
    return this.#work.resumeWork(...args)
  }

  stopWork(...args: Parameters<WorkObject['stopWork']>): ReturnType<WorkObject['stopWork']> {
    if (!this.#work) throw new Error('object_role_mismatch')
    return this.#work.stopWork(...args)
  }

  retryWork(...args: Parameters<WorkObject['retryWork']>): ReturnType<WorkObject['retryWork']> {
    if (!this.#work) throw new Error('object_role_mismatch')
    return this.#work.retryWork(...args)
  }

  workDeferredCalls(
    ...args: Parameters<WorkObject['workDeferredCalls']>
  ): ReturnType<WorkObject['workDeferredCalls']> {
    if (!this.#work) throw new Error('object_role_mismatch')
    return this.#work.workDeferredCalls(...args)
  }

  workHistory(
    ...args: Parameters<WorkObject['workHistory']>
  ): ReturnType<WorkObject['workHistory']> {
    if (!this.#work) throw new Error('object_role_mismatch')
    return this.#work.workHistory(...args)
  }

  resolveWorkDeferredCall(
    ...args: Parameters<WorkObject['resolveWorkDeferredCall']>
  ): ReturnType<WorkObject['resolveWorkDeferredCall']> {
    if (!this.#work) throw new Error('object_role_mismatch')
    return this.#work.resolveWorkDeferredCall(...args)
  }

  fenceWork(...args: Parameters<WorkObject['fenceWork']>): Promise<boolean> {
    if (this.#work === undefined)
      throw new Error('object_role_mismatch: work command on non-work object')
    return this.#work.fenceWork(...args)
  }

  purgeWorkStorage(
    ...args: Parameters<WorkObject['purgeWorkStorage']>
  ): ReturnType<WorkObject['purgeWorkStorage']> {
    if (this.#work === undefined)
      throw new Error('object_role_mismatch: work command on non-work object')
    return this.#work.purgeWorkStorage(...args)
  }

  readWork(...args: Parameters<WorkObject['readWork']>): ReturnType<WorkObject['readWork']> {
    if (this.#work === undefined)
      throw new Error('object_role_mismatch: work command on non-work object')
    return this.#work.readWork(...args)
  }

  invalidateCredentials(
    ...args: Parameters<Agent['invalidateCredentials']>
  ): ReturnType<Agent['invalidateCredentials']> {
    return this.#requireAgent().invalidateCredentials(...args)
  }

  beginLogin(...args: Parameters<Agent['beginLogin']>): ReturnType<Agent['beginLogin']> {
    return this.#requireAgent().beginLogin(...args)
  }

  submitLogin(...args: Parameters<Agent['submitLogin']>): ReturnType<Agent['submitLogin']> {
    return this.#requireAgent().submitLogin(...args)
  }

  ingestEvent(...args: Parameters<Agent['ingestEvent']>): ReturnType<Agent['ingestEvent']> {
    return this.#requireAgent().ingestEvent(...args)
  }

  sendMessage(...args: Parameters<Agent['sendMessage']>): ReturnType<Agent['sendMessage']> {
    return this.#requireAgent().sendMessage(...args)
  }

  startSession(...args: Parameters<Agent['startSession']>): ReturnType<Agent['startSession']> {
    return this.#requireAgent().startSession(...args)
  }

  send(...args: Parameters<Agent['send']>): ReturnType<Agent['send']> {
    return this.#requireAgent().send(...args)
  }

  attention(...args: Parameters<Agent['attention']>): ReturnType<Agent['attention']> {
    return this.#requireAgent().attention(...args)
  }

  deferredCalls(...args: Parameters<Agent['deferredCalls']>): ReturnType<Agent['deferredCalls']> {
    return this.#requireAgent().deferredCalls(...args)
  }

  pendingApprovals(
    ...args: Parameters<Agent['pendingApprovals']>
  ): ReturnType<Agent['pendingApprovals']> {
    return this.#requireAgent().pendingApprovals(...args)
  }

  resolveDeferredCall(
    ...args: Parameters<Agent['resolveDeferredCall']>
  ): ReturnType<Agent['resolveDeferredCall']> {
    return this.#requireAgent().resolveDeferredCall(...args)
  }

  #artifactOwner(): Agent {
    if (this.#agent !== undefined) return this.#agent
    if (this.#work !== undefined) return this.#work
    throw new Error('object_role_mismatch: artifact command outside agent or work object')
  }

  uploadArtifact(
    ...args: Parameters<Agent['uploadArtifact']>
  ): ReturnType<Agent['uploadArtifact']> {
    return this.#requireAgent().uploadArtifact(...args)
  }

  listArtifacts(...args: Parameters<Agent['listArtifacts']>): ReturnType<Agent['listArtifacts']> {
    return this.#artifactOwner().listArtifacts(...args)
  }

  downloadArtifact(
    ...args: Parameters<Agent['downloadArtifact']>
  ): ReturnType<Agent['downloadArtifact']> {
    return this.#artifactOwner().downloadArtifact(...args)
  }

  deleteArtifact(
    ...args: Parameters<Agent['deleteArtifact']>
  ): ReturnType<Agent['deleteArtifact']> {
    return this.#requireAgent().deleteArtifact(...args)
  }

  restoreArtifact(
    ...args: Parameters<Agent['restoreArtifact']>
  ): ReturnType<Agent['restoreArtifact']> {
    return this.#requireAgent().restoreArtifact(...args)
  }

  artifactsAvailability(
    ...args: Parameters<Agent['artifactsAvailability']>
  ): ReturnType<Agent['artifactsAvailability']> {
    return this.#requireAgent().artifactsAvailability(...args)
  }

  getConfig(...args: Parameters<Agent['getConfig']>): ReturnType<Agent['getConfig']> {
    return this.#requireAgent().getConfig(...args)
  }

  subscribe(...args: Parameters<Agent['subscribe']>): ReturnType<Agent['subscribe']> {
    return this.#requireAgent().subscribe(...args)
  }

  applyConfig(...args: Parameters<Agent['applyConfig']>): ReturnType<Agent['applyConfig']> {
    return this.#requireAgent().applyConfig(...args)
  }

  stop(...args: Parameters<Agent['stop']>): ReturnType<Agent['stop']> {
    return this.#requireAgent().stop(...args)
  }

  cancel(...args: Parameters<Agent['cancel']>): ReturnType<Agent['cancel']> {
    return this.#requireAgent().cancel(...args)
  }

  sendTo(...args: Parameters<Agent['sendTo']>): ReturnType<Agent['sendTo']> {
    return this.#requireAgent().sendTo(...args)
  }

  contactDelivery(
    ...args: Parameters<Agent['contactDelivery']>
  ): ReturnType<Agent['contactDelivery']> {
    return this.#requireAgent().contactDelivery(...args)
  }

  acceptTrackedContact(
    ...args: Parameters<Agent['acceptTrackedContact']>
  ): ReturnType<Agent['acceptTrackedContact']> {
    return this.#requireAgent().acceptTrackedContact(...args)
  }

  trackedContactResult(
    ...args: Parameters<Agent['trackedContactResult']>
  ): ReturnType<Agent['trackedContactResult']> {
    return this.#requireAgent().trackedContactResult(...args)
  }

  contactCompletion(
    ...args: Parameters<Agent['contactCompletion']>
  ): ReturnType<Agent['contactCompletion']> {
    return this.#requireAgent().contactCompletion(...args)
  }

  acknowledgeTrackedContact(
    ...args: Parameters<Agent['acknowledgeTrackedContact']>
  ): ReturnType<Agent['acknowledgeTrackedContact']> {
    return this.#requireAgent().acknowledgeTrackedContact(...args)
  }

  cleanupRequiredOverride(
    ...args: Parameters<Agent['cleanupRequiredOverride']>
  ): ReturnType<Agent['cleanupRequiredOverride']> {
    return this.#requireAgent().cleanupRequiredOverride(...args)
  }

  applyExtractionOperation(
    ...args: Parameters<Agent['applyExtractionOperation']>
  ): ReturnType<Agent['applyExtractionOperation']> {
    return this.#requireAgent().applyExtractionOperation(...args)
  }

  workspaceRoute(
    ...args: Parameters<Agent['workspaceRoute']>
  ): ReturnType<Agent['workspaceRoute']> {
    return this.#requireAgent().workspaceRoute(...args)
  }

  workspaceReply(
    ...args: Parameters<Agent['workspaceReply']>
  ): ReturnType<Agent['workspaceReply']> {
    return this.#requireAgent().workspaceReply(...args)
  }

  cancelWorkspaceReply(
    ...args: Parameters<Agent['cancelWorkspaceReply']>
  ): ReturnType<Agent['cancelWorkspaceReply']> {
    return this.#requireAgent().cancelWorkspaceReply(...args)
  }

  usageSince(...args: Parameters<Agent['usageSince']>): ReturnType<Agent['usageSince']> {
    return this.#requireRuntime().usageSince(...args)
  }

  acknowledgeUsage(
    ...args: Parameters<Agent['acknowledgeUsage']>
  ): ReturnType<Agent['acknowledgeUsage']> {
    return this.#requireRuntime().acknowledgeUsage(...args)
  }

  scheduledTasks(
    ...args: Parameters<Agent['scheduledTasks']>
  ): ReturnType<Agent['scheduledTasks']> {
    return this.#requireAgent().scheduledTasks(...args)
  }

  seedScheduledTasks(
    ...args: Parameters<Agent['seedScheduledTasks']>
  ): ReturnType<Agent['seedScheduledTasks']> {
    return this.#requireAgent().seedScheduledTasks(...args)
  }

  manageScheduledTask(
    ...args: Parameters<Agent['manageScheduledTask']>
  ): ReturnType<Agent['manageScheduledTask']> {
    return this.#requireAgent().manageScheduledTask(...args)
  }

  recentEntries(...args: Parameters<Agent['recentEntries']>): ReturnType<Agent['recentEntries']> {
    return this.#requireAgent().recentEntries(...args)
  }

  notifications(...args: Parameters<Agent['notifications']>): ReturnType<Agent['notifications']> {
    return this.#requireAgent().notifications(...args)
  }

  mcpCredentialNotice(
    ...args: Parameters<Agent['mcpCredentialNotice']>
  ): ReturnType<Agent['mcpCredentialNotice']> {
    return this.#requireAgent().mcpCredentialNotice(...args)
  }

  mcpCatalogNotice(
    ...args: Parameters<Agent['mcpCatalogNotice']>
  ): ReturnType<Agent['mcpCatalogNotice']> {
    return this.#requireAgent().mcpCatalogNotice(...args)
  }

  mcpRegistrationNotice(
    ...args: Parameters<Agent['mcpRegistrationNotice']>
  ): ReturnType<Agent['mcpRegistrationNotice']> {
    return this.#requireAgent().mcpRegistrationNotice(...args)
  }

  history(...args: Parameters<Agent['history']>): ReturnType<Agent['history']> {
    return this.#requireAgent().history(...args)
  }

  notificationSummary(
    ...args: Parameters<Agent['notificationSummary']>
  ): ReturnType<Agent['notificationSummary']> {
    return this.#requireAgent().notificationSummary(...args)
  }

  unreadNotificationCount(
    ...args: Parameters<Agent['unreadNotificationCount']>
  ): ReturnType<Agent['unreadNotificationCount']> {
    return this.#requireAgent().unreadNotificationCount(...args)
  }

  markAllNotificationsRead(
    ...args: Parameters<Agent['markAllNotificationsRead']>
  ): ReturnType<Agent['markAllNotificationsRead']> {
    return this.#requireAgent().markAllNotificationsRead(...args)
  }

  readNotification(
    ...args: Parameters<Agent['readNotification']>
  ): ReturnType<Agent['readNotification']> {
    return this.#requireAgent().readNotification(...args)
  }

  diagnostics(...args: Parameters<Agent['diagnostics']>): ReturnType<Agent['diagnostics']> {
    return this.#requireAgent().diagnostics(...args)
  }

  snapshot(...args: Parameters<Agent['snapshot']>): ReturnType<Agent['snapshot']> {
    return this.#requireAgent().snapshot(...args)
  }

  submission(...args: Parameters<Agent['submission']>): ReturnType<Agent['submission']> {
    return this.#requireAgent().submission(...args)
  }

  readEntries(...args: Parameters<Agent['readEntries']>): ReturnType<Agent['readEntries']> {
    return this.#requireAgent().readEntries(...args)
  }

  memoryChanged(...args: Parameters<Agent['memoryChanged']>): ReturnType<Agent['memoryChanged']> {
    return this.#requireAgent().memoryChanged(...args)
  }

  prune(...args: Parameters<Agent['prune']>): ReturnType<Agent['prune']> {
    return this.#requireAgent().prune(...args)
  }

  enqueue(...args: Parameters<Agent['enqueue']>): ReturnType<Agent['enqueue']> {
    return this.#requireAgent().enqueue(...args)
  }

  jobStatus(...args: Parameters<Agent['jobStatus']>): ReturnType<Agent['jobStatus']> {
    return this.#requireAgent().jobStatus(...args)
  }

  consolidate(...args: Parameters<Agent['consolidate']>): ReturnType<Agent['consolidate']> {
    return this.#requireAgent().consolidate(...args)
  }

  declineMemoryJobsOf(
    ...args: Parameters<Agent['declineMemoryJobsOf']>
  ): ReturnType<Agent['declineMemoryJobsOf']> {
    return this.#requireAgent().declineMemoryJobsOf(...args)
  }

  purgeStorage(...args: Parameters<Agent['purgeStorage']>): ReturnType<Agent['purgeStorage']> {
    return this.#requireAgent().purgeStorage(...args)
  }

  initializeWorkspace(input: InitializeWorkspaceInput): Promise<WorkspaceState> {
    return this.#requireWorkspace().initializeWorkspace(input)
  }

  workspaceState(): Promise<WorkspaceState> {
    return this.#requireWorkspace().workspaceState()
  }

  workspaceDiscoveryState(): Promise<WorkspaceState> {
    return this.#requireWorkspace().workspaceDiscoveryState()
  }

  workspaceReadEntries(request: {
    after: number
    limit: number
    throughEntry?: number
  }): Promise<WorkspaceExtractionPage> {
    return this.#requireWorkspace().workspaceReadEntries(request)
  }

  deferWorkspaceExtraction(): Promise<void> {
    return this.#requireAgent().deferWorkspaceExtraction()
  }

  resumeWorkspaceExtraction(agentId: string): Promise<void> {
    return this.#requireWorkspace().resumeWorkspaceExtraction(agentId)
  }

  workspaceExtractionContext(): Promise<WorkspaceExtractionContext> {
    return this.#requireWorkspace().workspaceExtractionContext()
  }

  workspaceMemoryChangedFor(scopes: string[]): Promise<void> {
    return this.#requireWorkspace().workspaceMemoryChangedFor(scopes)
  }

  workspaceCurationAllowed(request: {
    scope: string
    from: number
    to: number
    retiresRoomFact?: boolean
  }): Promise<boolean> {
    return this.#requireWorkspace().workspaceCurationAllowed(request)
  }

  workspaceFiles(query: WorkspaceFileListQuery = {}): Promise<WorkspaceFileView[]> {
    return this.#requireWorkspace().workspaceFiles(query)
  }

  workspaceUploadFile(request: WorkspaceFileUploadRequest): Promise<WorkspaceFileView> {
    return this.#requireWorkspace().workspaceUploadFile(request)
  }

  workspaceFile(fileId: string): Promise<WorkspaceFileView> {
    return this.#requireWorkspace().workspaceFile(fileId)
  }

  workspaceDownloadFile(fileId: string): Promise<WorkspaceFileDownload> {
    return this.#requireWorkspace().workspaceDownloadFile(fileId)
  }

  workspaceDeleteFile(request: WorkspaceFileDeleteRequest): Promise<void> {
    return this.#requireWorkspace().workspaceDeleteFile(request)
  }

  workspaceImportDmArtifact(request: WorkspaceDmImportRequest): Promise<WorkspaceFileView> {
    return this.#requireWorkspace().workspaceImportDmArtifact(request)
  }

  workspaceSaveWorkArtifact(input: {
    workId: string
    sourceMessageId: string
    authorAgentId: string
    memberGeneration: number
    artifactId: string
    filename: string
    mediaType: string
    bytes: Uint8Array
  }): Promise<WorkspaceFileView> {
    return this.#requireWorkspace().workspaceSaveWorkArtifact(input)
  }

  workspaceWorkFiles(workId: string): Promise<WorkspaceFileView[]> {
    return this.#requireWorkspace().workspaceWorkFiles(workId)
  }

  workspaceResolveWorkInputs(fileIds: readonly string[]): Promise<WorkspaceFileView[]> {
    return this.#requireWorkspace().workspaceResolveWorkInputs(fileIds)
  }

  workspacePublishWorkReport(input: WorkspaceWorkReportInput): Promise<WorkspaceWorkReportResult> {
    return this.#requireWorkspace().workspacePublishWorkReport(input)
  }

  workspaceWorkReportReceipt(input: { workId: string; receipt: string; payloadHash: string }) {
    return this.#requireWorkspace().workspaceWorkReportReceipt(input)
  }

  workspaceLinkWork(link: WorkspaceWorkLink): Promise<void> {
    return this.#requireWorkspace().workspaceLinkWork(link)
  }

  workspaceCreateWorkSchedule(request: WorkScheduleCreateRequest): Promise<WorkScheduleView> {
    return this.#requireWorkspace().workspaceCreateWorkSchedule(request)
  }

  workspaceWorkSchedules(): Promise<WorkScheduleView[]> {
    return this.#requireWorkspace().workspaceWorkSchedules()
  }

  workspaceControlWorkSchedule(
    scheduleId: string,
    request: WorkScheduleControlRequest,
  ): Promise<WorkScheduleView> {
    return this.#requireWorkspace().workspaceControlWorkSchedule(scheduleId, request)
  }

  workspaceWorks(): Promise<WorkspaceWorkLink[]> {
    return this.#requireWorkspace().workspaceWorks()
  }

  workspaceOwnerUrls(messageId: string): Promise<string[]> {
    return this.#requireWorkspace().workspaceOwnerUrls(messageId)
  }

  workspaceWorkSource(request: { messageId: string }): Promise<WorkspaceWorkSource | undefined> {
    return this.#requireWorkspace().workspaceWorkSource(request)
  }

  workspaceEvidenceMeta(request: {
    from: number
    to: number
  }): Promise<WorkspaceEvidenceSource | undefined> {
    return this.#requireWorkspace().workspaceEvidenceMeta(request)
  }

  workspaceMemorySourceQuote(request: {
    scope: string
    from: number
    to: number
    messageId?: string
  }): Promise<
    { quote: string; conversationName: string; seq: number; messageId: string } | undefined
  > {
    return this.#requireWorkspace().workspaceMemorySourceQuote(request)
  }

  updateWorkspace(input: UpdateWorkspaceInput): Promise<WorkspaceState> {
    return this.#requireWorkspace().updateWorkspace(input)
  }

  workspaceMembersReplay(input: ChangeWorkspaceMembersInput): Promise<WorkspaceState | null> {
    return this.#requireWorkspace().workspaceMembersReplay(input)
  }

  changeWorkspaceMembers(input: ChangeWorkspaceMembersInput): Promise<WorkspaceState> {
    return this.#requireWorkspace().changeWorkspaceMembers(input)
  }

  setWorkspaceMemberParticipation(
    input: SetWorkspaceMemberParticipationInput,
  ): Promise<WorkspaceState> {
    return this.#requireWorkspace().setWorkspaceMemberParticipation(input)
  }

  archiveWorkspace(input: WorkspaceLifecycleInput): Promise<WorkspaceState> {
    return this.#requireWorkspace().archiveWorkspace(input)
  }

  restoreWorkspace(input: WorkspaceLifecycleInput): Promise<WorkspaceState> {
    return this.#requireWorkspace().restoreWorkspace(input)
  }

  workspaceSend(request: SendWorkspaceMessageInput): Promise<WorkspaceSendState> {
    return this.#requireWorkspace().workspaceSend(request)
  }

  workspaceStop(input: StopWorkspaceInput): Promise<WorkspaceStopState> {
    return this.#requireWorkspace().workspaceStop(input)
  }

  workspaceRetry(input: RetryWorkspaceTurnInput): Promise<WorkspaceTurnRecord> {
    return this.#requireWorkspace().workspaceRetry(input)
  }

  workspaceHistory(input: WorkspaceHistoryInput): Promise<WorkspaceHistoryState> {
    return this.#requireWorkspace().workspaceHistory(input)
  }

  workspaceMarkRead(input: MarkWorkspaceReadInput): Promise<number> {
    return this.#requireWorkspace().workspaceMarkRead(input)
  }

  workspaceInvalidateWork(
    ...args: Parameters<WorkspaceObject['workspaceInvalidateWork']>
  ): ReturnType<WorkspaceObject['workspaceInvalidateWork']> {
    return this.#requireWorkspace().workspaceInvalidateWork(...args)
  }

  workspaceSubscribe(
    ...args: Parameters<WorkspaceObject['workspaceSubscribe']>
  ): ReturnType<WorkspaceObject['workspaceSubscribe']> {
    return this.#requireWorkspace().workspaceSubscribe(...args)
  }

  workspaceTurnActive(
    ...args: Parameters<WorkspaceObject['workspaceTurnActive']>
  ): ReturnType<WorkspaceObject['workspaceTurnActive']> {
    return this.#requireWorkspace().workspaceTurnActive(...args)
  }

  workspaceTurnEligible(
    ...args: Parameters<WorkspaceObject['workspaceTurnEligible']>
  ): ReturnType<WorkspaceObject['workspaceTurnEligible']> {
    return this.#requireWorkspace().workspaceTurnEligible(...args)
  }

  workspaceTurnDelta(
    ...args: Parameters<WorkspaceObject['workspaceTurnDelta']>
  ): ReturnType<WorkspaceObject['workspaceTurnDelta']> {
    return this.#requireWorkspace().workspaceTurnDelta(...args)
  }

  workspaceTurnReset(
    ...args: Parameters<WorkspaceObject['workspaceTurnReset']>
  ): ReturnType<WorkspaceObject['workspaceTurnReset']> {
    return this.#requireWorkspace().workspaceTurnReset(...args)
  }

  subscribeWorkspaceDirectory(
    ...args: Parameters<WorkspaceDirectoryObject['subscribeWorkspaceDirectory']>
  ): ReturnType<WorkspaceDirectoryObject['subscribeWorkspaceDirectory']> {
    return this.#requireDirectory().subscribeWorkspaceDirectory(...args)
  }

  publishWorkspaceSummary(
    ...args: Parameters<WorkspaceDirectoryObject['publishWorkspaceSummary']>
  ): ReturnType<WorkspaceDirectoryObject['publishWorkspaceSummary']> {
    return this.#requireDirectory().publishWorkspaceSummary(...args)
  }

  publishWorkspaceWork(
    ...args: Parameters<WorkspaceDirectoryObject['publishWorkspaceWork']>
  ): ReturnType<WorkspaceDirectoryObject['publishWorkspaceWork']> {
    return this.#requireDirectory().publishWorkspaceWork(...args)
  }
}
