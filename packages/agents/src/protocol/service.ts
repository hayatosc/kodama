import type {
  AgentStatus,
  AgentSummary,
  CreateAgentRequest,
  SetMainAgentRequest,
} from './agents.ts'
import type { ArtifactUpload, ArtifactMetadata } from './artifacts.ts'
import type { AuditPage, AuditQuery } from './audit.ts'
import type { AvatarChoice } from './avatar.ts'
import type { AgentCatalog, ProviderCatalog, ProviderSearchSetting } from './catalog.ts'
import type {
  AgentSnapshotResponse,
  ChatDiagnostics,
  HistoryQuery,
  SendMessageRequest,
  SendMessageResponse,
  SubmissionResponse,
} from './chat.ts'
import type {
  ConfigVersion,
  ConfigWriteResult,
  RenameAgentRequest,
  RollbackConfigRequest,
  SeedResult,
  UpdateConfigRequest,
} from './config.ts'
import type { ConsistencyReport } from './consistency.ts'
import type {
  CredentialCoverage,
  CredentialMetadata,
  ReviewedCredentialRevocation,
  SubscriptionLoginStart,
} from './credentials.ts'
import type {
  WorkspaceFileView,
  WorkspaceFileUploadRequest,
  WorkspaceFileDeleteRequest,
  WorkspaceDmImportRequest,
  WorkspaceFileDownload,
} from './files.ts'
import type {
  HandoffDestination,
  HandoffView,
  HandoffUpdateRequest,
  HandoffConfirmRequest,
  HandoffDismissRequest,
  HandoffRetryRequest,
} from './handoffs.ts'
import type {
  AttentionItem,
  DeferredCallView,
  IngestEventRequest,
  IngestEventResponse,
  ResolveDeferredCallRequest,
  ResolveDeferredCallResponse,
} from './inbox.ts'
import type {
  MemoryPage,
  MemoryReport,
  WorkspaceMemoryMutation,
  WorkspaceMemoryMutationResult,
  WorkspaceMemoryPage,
  WorkspaceMemoryQuery,
  WorkspaceMemorySourceOpen,
  WorkspaceMemorySourceOpenResult,
  MemoryQuery,
} from './memory.ts'
import type { NotificationPage, NotificationQuery, NotificationRead } from './notifications.ts'
import type { McpAuthRequest, McpAuthResponse, McpManageRequest, McpManageResponse } from './mcp.ts'
import type {
  AgentPresetSummary,
  ApplyAgentPresetRequest,
  ApplyAgentPresetResult,
  CreateAgentFromPresetRequest,
} from './presets.ts'
import type {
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
} from './reviews.ts'
import type { ScheduledTaskPage, ScheduledTaskQuery } from './schedules.ts'
import type { UsageQuery, UsageReport } from './usage.ts'
import type {
  WorkspaceWorkSummary,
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
} from './work.ts'
import type {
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
  SetWorkspaceMemberParticipationRequest,
  WorkspaceSendResponse,
  WorkspaceStopRequest,
  WorkspaceStopResponse,
  WorkspaceSubscribeOptions,
  WorkspaceSummary,
  WorkspaceView,
  WorkspaceDiscoveryPage,
  WorkspaceDiscoveryQuery,
  WorkspaceOverview,
  WorkspaceStatusView,
} from './workspaces.ts'

export interface AgentServiceRpc {
  listAgents(filter?: {
    kind?: 'working' | 'dedicated'
    status?: AgentStatus
  }): Promise<AgentSummary[]>
  getAgent(agentId: string): Promise<AgentSummary>
  resolveAgent(ref: string): Promise<AgentSummary>
  getMainAgent(): Promise<{ agentId?: string; generation: number; updatedAt?: number }>
  setMainAgent(
    request: SetMainAgentRequest,
  ): Promise<{ agentId?: string; generation: number; updatedAt?: number }>
  diagnostics(agentId: string, submissionId?: number): Promise<ChatDiagnostics>
  snapshot(agentId: string): Promise<AgentSnapshotResponse>
  attention(agentId: string): Promise<AttentionItem[]>
  deferredCalls(agentId: string): Promise<DeferredCallView[]>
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
  earlierHistory(agentId: string, query: HistoryQuery): Promise<string>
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
  workspaceOverview(workspaceId: string): Promise<WorkspaceOverview>
  workspaceStatus(workspaceId: string): Promise<WorkspaceStatusView>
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
  deleteArtifact(agentId: string, artifactId: string): Promise<void>
  send(agentId: string, message: SendMessageRequest): Promise<ReadableStream<Uint8Array>>
  sendMessage(agentId: string, message: SendMessageRequest): Promise<SendMessageResponse>
  sendHandoffRewrite(
    agentId: string,
    message: SendMessageRequest & Required<Pick<SendMessageRequest, 'handoffRewrite'>>,
  ): Promise<SendMessageResponse>
  sendAttachedMessage(
    agentId: string,
    message: SendMessageRequest & { attachmentIds: string[] },
  ): Promise<SendMessageResponse>
  ingestEvent(agentId: string, request: IngestEventRequest): Promise<IngestEventResponse>
  submission(agentId: string, requestId: string): Promise<SubmissionResponse | undefined>
  cancel(agentId: string): Promise<void>
  notifications(agentId: string, query?: NotificationQuery): Promise<NotificationPage>
  unreadNotificationCount(agentId: string): Promise<number>
  markAllNotificationsRead(agentId: string): Promise<void>
  readNotification(agentId: string, request: NotificationRead): Promise<boolean>
  scheduledTasks(agentId: string, query?: ScheduledTaskQuery): Promise<ScheduledTaskPage>
  memoryReports(): Promise<MemoryReport[]>
  memories(agentId: string, query?: MemoryQuery): Promise<MemoryPage>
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
  readWork(workspaceId: string, workId: string): Promise<WorkView>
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
  workDeferredCalls(workspaceId: string, workId: string): Promise<DeferredCallView[]>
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

  getInstallationId(): Promise<string>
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
  revokeCredential(credentialId: string): Promise<ReviewedCredentialRevocation>
  revokeReviewedCredential(
    credentialId: string,
    reviewedAgents: string[],
  ): Promise<ReviewedCredentialRevocation>
  usage(query: UsageQuery): Promise<UsageReport>
  audit(query: AuditQuery): Promise<AuditPage>
  consistencyReport(): Promise<ConsistencyReport | undefined>
  checkConsistency(): Promise<ConsistencyReport>
  mcpManage(input: McpManageRequest): Promise<McpManageResponse>
  mcpAuth(input: McpAuthRequest): Promise<McpAuthResponse>
}
