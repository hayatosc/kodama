import type {
  AgentCatalog,
  ArtifactUpload,
  ArtifactAvailability,
  ArtifactMetadata,
  AgentStatus,
  AgentSummary,
  AvatarChoice,
  AuditPage,
  AuditQuery,
  ChatDiagnostics,
  ConfigVersion,
  ConfigWriteResult,
  ConsistencyReport,
  AgentPresetSummary,
  ApplyAgentPresetRequest,
  ApplyAgentPresetResult,
  CreateAgentFromPresetRequest,
  CreateAgentRequest,
  CredentialCoverage,
  CredentialMetadata,
  ProviderCatalog,
  ProviderSearchSetting,
  RenameAgentRequest,
  ReviewedCredentialRevocation,
  ReviewSettings,
  ReviewSummary,
  ReviewFinding,
  ReviewFindingsRequest,
  ReviewRun,
  ReviewSessionKey,
  ReviewStep,
  ReviewStepResult,
  ReviewSessionRequest,
  ReviewSessionState,
  RollbackConfigRequest,
  SubscriptionLoginStart,
  UsageQuery,
  UsageReport,
  DeferredCallView,
  MemoryPage,
  MemoryReport,
  WorkspaceMemoryMutation,
  WorkspaceMemoryMutationResult,
  WorkspaceMemoryPage,
  WorkspaceMemoryQuery,
  WorkspaceMemorySourceOpen,
  WorkspaceMemorySourceOpenResult,
  MemoryQuery,
  ReviseMemoryRequest,
  NotificationPage,
  HistoryPage,
  HistoryQuery,
  NotificationQuery,
  OfficePreview,
  ResolveDeferredCallRequest,
  ResolveDeferredCallResponse,
  ScheduledTaskPage,
  ScheduledTaskQuery,
  TaskProgressView,
  ManageScheduledTaskRequest,
  SeedResult,
  SendMessageRequest,
  SendMessageResponse,
  SubmissionResponse,
  UpdateConfigRequest,
  ChangeWorkspaceMembersRequest,
  CreateWorkspaceRequest,
  UpdateWorkspaceRequest,
  WorkspaceHistoryPage,
  WorkspaceHistoryQuery,
  WorkspaceLifecycleRequest,
  WorkspaceListFilter,
  WorkspaceMarkReadRequest,
  WorkspaceReadPosition,
  WorkspaceRetryRequest,
  WorkspaceRetryResponse,
  WorkspaceSendRequest,
  SetMainAgentRequest,
  SetWorkspaceMemberParticipationRequest,
  WorkspaceSendResponse,
  WorkspaceStopRequest,
  WorkspaceStopResponse,
  WorkspaceSubscribeOptions,
  WorkspaceSummary,
  WorkspaceView,
  WorkspaceDiscoveryPage,
  WorkspaceDiscoveryQuery,
  WorkspaceWorkSummary,
  WorkspaceFileView,
  WorkspaceFileUploadRequest,
  WorkspaceFileDeleteRequest,
  WorkspaceDmImportRequest,
  WorkspaceFileDownload,
  WorkProgressView,
  WorkView,
  WorkStartRequest,
  WorkScheduleCreateRequest,
  WorkScheduleControlRequest,
  WorkScheduleView,
  WorkFollowUpRequest,
  WorkControlRequest,
  WorkApprovalDecisionRequest,
  WorkAnswerRequest,
  HandoffDestination,
  HandoffView,
  HandoffUpdateRequest,
  HandoffConfirmRequest,
  HandoffDismissRequest,
  HandoffRetryRequest,
} from '@kodama/agents/protocol'

export interface AgentServiceRpc {
  listAgents(filter?: {
    kind?: 'working' | 'dedicated'
    status?: AgentStatus
  }): Promise<AgentSummary[]>
  getAgent(agentId: string): Promise<AgentSummary>
  getMainAgent(): Promise<{ agentId?: string; generation: number; updatedAt?: number }>
  setMainAgent(
    request: SetMainAgentRequest,
  ): Promise<{ agentId?: string; generation: number; updatedAt?: number }>
  diagnostics(agentId: string, submissionId?: number): Promise<ChatDiagnostics>
  getConfig(agentId: string): Promise<ConfigVersion>
  updateConfig(agentId: string, request: UpdateConfigRequest): Promise<ConfigWriteResult>
  catalog(): Promise<AgentCatalog>
  reviewSession(request: ReviewSessionRequest): Promise<ReviewSessionState>
  reviewStep(key: ReviewSessionKey, input: ReviewStep): Promise<ReviewStepResult>
  recordReview(request: ReviewRun): Promise<void>
  reviewSettings(): Promise<ReviewSettings>
  setReviewSettings(request: ReviewSettings): Promise<ReviewSettings>
  listReviews(): Promise<ReviewSummary[]>
  reviewFindings(request: ReviewFindingsRequest): Promise<ReviewFinding[] | null>
  subscribe(agentId: string): Promise<ReadableStream<Uint8Array>>
  listWorkspaces(filter?: WorkspaceListFilter): Promise<WorkspaceSummary[]>
  getWorkspace(workspaceId: string): Promise<WorkspaceView>
  createWorkspace(request: CreateWorkspaceRequest): Promise<WorkspaceView>
  updateWorkspace(workspaceId: string, request: UpdateWorkspaceRequest): Promise<WorkspaceView>
  changeWorkspaceMembers(
    workspaceId: string,
    request: ChangeWorkspaceMembersRequest,
  ): Promise<WorkspaceView>
  archiveWorkspace(workspaceId: string, request: WorkspaceLifecycleRequest): Promise<WorkspaceView>
  restoreWorkspace(workspaceId: string, request: WorkspaceLifecycleRequest): Promise<WorkspaceView>
  workspaceTimeline(
    workspaceId: string,
    query?: WorkspaceHistoryQuery,
  ): Promise<WorkspaceHistoryPage>
  sendWorkspaceMessage(
    workspaceId: string,
    request: WorkspaceSendRequest,
  ): Promise<WorkspaceSendResponse>
  discoverWorkspaces(query?: WorkspaceDiscoveryQuery): Promise<WorkspaceDiscoveryPage>
  handoffDestination(workspaceId: string): Promise<HandoffDestination | null>
  getHandoff(handoffKey: string): Promise<HandoffView>
  workspaceHandoffReceipts(sourceAgentId: string, sourceRequestId: string): Promise<HandoffView[]>
  workspaceHandoffReceiptsForRequests(
    sourceAgentId: string,
    requestIds: readonly string[],
  ): Promise<HandoffView[]>
  updateHandoff(handoffKey: string, request: HandoffUpdateRequest): Promise<HandoffView>
  confirmHandoff(handoffKey: string, request?: HandoffConfirmRequest): Promise<HandoffView>
  dismissHandoff(handoffKey: string, request?: HandoffDismissRequest): Promise<HandoffView>
  retryHandoff(handoffKey: string, request?: HandoffRetryRequest): Promise<HandoffView>
  setWorkspaceMemberParticipation(
    workspaceId: string,
    request: SetWorkspaceMemberParticipationRequest,
  ): Promise<WorkspaceView>
  stopWorkspace(workspaceId: string, request?: WorkspaceStopRequest): Promise<WorkspaceStopResponse>
  retryWorkspaceTurn(
    workspaceId: string,
    request: WorkspaceRetryRequest,
  ): Promise<WorkspaceRetryResponse>
  markWorkspaceRead(
    workspaceId: string,
    request: WorkspaceMarkReadRequest,
  ): Promise<WorkspaceReadPosition>
  subscribeWorkspaceDirectory(): Promise<ReadableStream<Uint8Array>>
  subscribeWorkspace(
    workspaceId: string,
    options?: WorkspaceSubscribeOptions,
  ): Promise<ReadableStream<Uint8Array>>
  uploadArtifact(agentId: string, file: ArtifactUpload): Promise<ArtifactMetadata>
  downloadArtifact(
    agentId: string,
    artifactId: string,
  ): Promise<ArtifactMetadata & { bytes: Uint8Array }>
  restoreArtifact(agentId: string, artifactId: string): Promise<void>
  artifactsAvailability(
    agentId: string,
    artifactIds: readonly string[],
  ): Promise<Record<string, ArtifactAvailability>>
  previewOffice(agentId: string, artifactId: string): Promise<OfficePreview | null>
  sendMessage(agentId: string, message: SendMessageRequest): Promise<SendMessageResponse>
  sendHandoffRewrite(
    agentId: string,
    message: SendMessageRequest & Required<Pick<SendMessageRequest, 'handoffRewrite'>>,
  ): Promise<SendMessageResponse>
  sendAttachedMessage(
    agentId: string,
    message: SendMessageRequest & { attachmentIds: string[] },
  ): Promise<SendMessageResponse>
  submission(agentId: string, requestId: string): Promise<SubmissionResponse | undefined>
  cancel(agentId: string): Promise<void>
  history(agentId: string, query: HistoryQuery): Promise<HistoryPage>
  notifications(agentId: string, query?: NotificationQuery): Promise<NotificationPage>
  waitingWorkspaces(): Promise<string[]>
  notificationSummary(agentId: string): Promise<{ unread: number; awaitingReply: boolean }>
  markAllNotificationsRead(agentId: string): Promise<void>
  scheduledTasks(agentId: string, query?: ScheduledTaskQuery): Promise<ScheduledTaskPage>
  manageScheduledTask(
    agentId: string,
    request: ManageScheduledTaskRequest,
  ): Promise<{ status: string }>
  taskProgress(agentId: string): Promise<TaskProgressView[]>
  memoryReports(): Promise<MemoryReport[]>
  memories(agentId: string, query?: MemoryQuery): Promise<MemoryPage>
  forgetMemory(agentId: string, memoryId: string): Promise<boolean>
  reviseMemory(agentId: string, request: ReviseMemoryRequest): Promise<boolean>
  workspaceMemories(workspaceId: string, query?: WorkspaceMemoryQuery): Promise<WorkspaceMemoryPage>
  mutateWorkspaceMemory(
    workspaceId: string,
    request: WorkspaceMemoryMutation,
  ): Promise<WorkspaceMemoryMutationResult>
  openWorkspaceMemorySource(
    workspaceId: string,
    request: WorkspaceMemorySourceOpen,
  ): Promise<WorkspaceMemorySourceOpenResult>
  pendingApprovals(
    agentId: string,
    page?: { cursor?: string; limit?: number },
  ): Promise<{
    calls: DeferredCallView[]
    decisions: Pick<DeferredCallView, 'approvalId' | 'state'>[]
    nextCursor?: string
  }>
  resolveDeferredCall(
    agentId: string,
    request: ResolveDeferredCallRequest,
  ): Promise<ResolveDeferredCallResponse>
  listWorkspaceFiles(
    workspaceId: string,
    query?: { before?: string; limit?: number },
  ): Promise<WorkspaceFileView[]>
  listWorkspaceWorkFiles(workspaceId: string, workId: string): Promise<WorkspaceFileView[]>
  uploadWorkspaceFile(
    workspaceId: string,
    request: WorkspaceFileUploadRequest,
  ): Promise<WorkspaceFileView>
  workspaceFile(workspaceId: string, fileId: string): Promise<WorkspaceFileView>
  downloadWorkspaceFile(workspaceId: string, fileId: string): Promise<WorkspaceFileDownload>
  previewWorkspaceFile(workspaceId: string, fileId: string): Promise<OfficePreview | null>
  deleteWorkspaceFile(workspaceId: string, request: WorkspaceFileDeleteRequest): Promise<void>
  importWorkspaceDmArtifact(
    workspaceId: string,
    request: WorkspaceDmImportRequest,
  ): Promise<WorkspaceFileView>
  listArtifacts(
    agentId: string,
    page?: { cursor?: string; limit?: number },
  ): Promise<ArtifactMetadata[]>
  listWorks(workspaceId: string): Promise<WorkspaceWorkSummary[]>
  workProgress(workspaceId: string, workId: string): Promise<WorkProgressView>
  startWork(request: WorkStartRequest): Promise<WorkView>
  createWorkSchedule(request: WorkScheduleCreateRequest): Promise<WorkScheduleView>
  listWorkSchedules(workspaceId: string): Promise<WorkScheduleView[]>
  controlWorkSchedule(
    workspaceId: string,
    scheduleId: string,
    request: WorkScheduleControlRequest,
  ): Promise<WorkScheduleView>
  followUpWork(workspaceId: string, workId: string, request: WorkFollowUpRequest): Promise<WorkView>
  pauseWork(workspaceId: string, workId: string, request: WorkControlRequest): Promise<WorkView>
  resumeWork(workspaceId: string, workId: string, request: WorkControlRequest): Promise<WorkView>
  stopWork(workspaceId: string, workId: string, request: WorkControlRequest): Promise<WorkView>
  retryWork(workspaceId: string, workId: string, request: WorkControlRequest): Promise<WorkView>
  resolveWorkApproval(
    workspaceId: string,
    workId: string,
    request: WorkApprovalDecisionRequest,
  ): Promise<ResolveDeferredCallResponse>
  answerWork(
    workspaceId: string,
    workId: string,
    request: WorkAnswerRequest,
  ): Promise<ResolveDeferredCallResponse>

  seed(): Promise<SeedResult>
  seedProviders(): Promise<string[]>
  listAgentPresets(): Promise<AgentPresetSummary[]>
  createAgent(request: CreateAgentRequest): Promise<AgentSummary>
  createAgentFromPreset(request: CreateAgentFromPresetRequest): Promise<AgentSummary>
  applyAgentPreset(
    agentId: string,
    request: ApplyAgentPresetRequest,
  ): Promise<ApplyAgentPresetResult>
  renameAgent(agentId: string, change: RenameAgentRequest): Promise<AgentSummary>
  setAgentAvatar(agentId: string, avatar: AvatarChoice | null): Promise<AgentSummary>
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
  setProviderSearchModel(request: {
    provider: string
    searchModel: string | null
  }): Promise<ProviderSearchSetting>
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
    expectedCredentialId?: string | null
  }): Promise<SubscriptionLoginStart>
  finishSubscriptionLogin(request: {
    expectedCredentialId: string | null
    login: string
    callbackUrl: string
  }): Promise<CredentialMetadata | SubscriptionLoginStart>
  revokeReviewedCredential(
    credentialId: string,
    reviewedAgents: string[],
  ): Promise<ReviewedCredentialRevocation>
  usage(query: UsageQuery): Promise<UsageReport>
  audit(query: AuditQuery): Promise<AuditPage>
  consistencyReport(): Promise<ConsistencyReport | undefined>
  checkConsistency(): Promise<ConsistencyReport>
  mcpManage(input: unknown): Promise<unknown>
  mcpAuth(input: unknown): Promise<unknown>
}

export interface UiEnv {
  AGENT_SERVICE: AgentServiceRpc
  ACCESS_TEAM_DOMAIN: string
  ACCESS_AUD: string
  REVIEWER_REPOSITORY_IDS?: string
  REVIEWER_GITHUB_APP_ID?: string
  REVIEWER_GITHUB_APP_PRIVATE_KEY?: string
}
