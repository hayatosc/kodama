import type { AvatarChoice } from './avatar.ts'
import type { AgentStatus } from './agents.ts'
import type { WorkspaceFileView } from './files.ts'
import type { WorkspaceWorkSummary } from './work.ts'

export const WORKSPACE_MENTION_LIMIT = 10
export const WORKSPACE_NAME_MAX_LENGTH = 100
export const WORKSPACE_INSTRUCTIONS_MAX_LENGTH = 8_000
export const WORKSPACE_MEMBER_LIMIT = 50

export type WorkspaceStatus = 'active' | 'archived'
export type WorkspaceParticipation = 'proactive' | 'normal' | 'quiet' | 'mentioned'

export interface WorkspaceMemberView {
  agentId: string
  displayName: string
  avatar?: AvatarChoice
  status: AgentStatus
  participation: WorkspaceParticipation
}

export interface WorkspaceSummary {
  workspaceId: string
  name: string
  status: WorkspaceStatus
  members: WorkspaceMemberView[]
  revision: number
  lastMessageSeq: number
  unreadCount: number
  working: boolean
  createdAt: number
  updatedAt: number
}

export interface WorkspaceView extends WorkspaceSummary {
  instructions: string
}

export type WorkspaceFreshness = 'fresh' | 'stale' | 'unavailable'

export interface WorkspaceDiscoveryQuery {
  query?: string
  status?: WorkspaceStatus
  waiting?: boolean
  cursor?: string
  limit?: number
}

export interface WorkspaceDiscoveryItem {
  workspaceId: string
  name: string
  status: WorkspaceStatus
  goals: string
  members: WorkspaceMemberView[]
  createdAt: number
  updatedAt: number
  working: boolean
  lastMessageSeq: number
  link: string
  freshness: WorkspaceFreshness
}

export interface WorkspaceDiscoveryPage {
  workspaces: WorkspaceDiscoveryItem[]
  nextCursor?: string
}

export interface WorkspaceOverviewTopic {
  seq: number
  content: string
  createdAt: number
}

export interface WorkspaceOverviewDecision {
  memoryId: string
  kind: string
  content: string
  observedAt: number
  createdAt: number
  sourceAvailable: boolean
}

export interface WorkspaceOverview {
  available: boolean
  workspaceId: string
  name?: string
  status?: WorkspaceStatus
  goals?: string
  members?: WorkspaceMemberView[]
  createdAt?: number
  updatedAt?: number
  working?: boolean
  lastMessageSeq?: number
  link?: string
  recentTopics?: WorkspaceOverviewTopic[]
  decisions?: WorkspaceOverviewDecision[]
  works?: WorkspaceWorkSummary[]
  freshness: WorkspaceFreshness
}

export interface WorkspaceStatusView {
  available: boolean
  workspaceId: string
  name?: string
  status?: WorkspaceStatus
  working?: boolean
  activeTurnCount?: number
  lastMessageSeq?: number
  createdAt?: number
  updatedAt?: number
  link?: string
  works?: WorkspaceWorkSummary[]
  freshness: WorkspaceFreshness
}

export interface WorkspaceListFilter {
  status?: WorkspaceStatus
  query?: string
  memberAgentId?: string
}

export interface CreateWorkspaceRequest {
  requestId: string
  name: string
  instructions?: string
  memberIds: string[]
}

export interface UpdateWorkspaceRequest {
  requestId: string
  name?: string
  instructions?: string
}

export interface ChangeWorkspaceMembersRequest {
  requestId: string
  memberIds: string[]
  /**
   * Members the caller based its edit on. When given, the edit is refused if the membership has
   * changed since, so a stale list cannot undo another edit.
   */
  expectedMemberIds?: string[]
}

export interface SetWorkspaceMemberParticipationRequest {
  requestId: string
  agentId: string
  participation: WorkspaceParticipation
}

export interface WorkspaceLifecycleRequest {
  requestId: string
}

export type WorkspaceMessageActor =
  | { kind: 'operator' }
  | { kind: 'system' }
  | { kind: 'agent'; agentId: string; displayName: string; avatar?: AvatarChoice }

export interface WorkspaceMessageView {
  seq: number
  messageId: string
  requestId: string
  workId?: string
  actor: WorkspaceMessageActor
  content: string
  context?: string
  mentions: string[]
  everyone?: boolean
  replyToMessageId?: string
  turnId?: string
  createdAt: number
}

export type WorkspaceTurnState = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface WorkspaceTurnView {
  turnId: string
  messageId: string
  agentId: string
  state: WorkspaceTurnState
  attempt: number
  createdAt: number
  startedAt?: number
  settledAt?: number
  error?: string
  resultMessageId?: string
  retryOfTurnId?: string
  partialText?: string
  optional?: boolean
  declined?: boolean
  slot?: number
  roundId?: string
}

export interface WorkspaceSendRequest {
  requestId: string
  content: string
  context?: string
  mentions?: string[]
  everyone?: boolean
  replyToMessageId?: string
}

export interface WorkspaceSendResponse {
  message: WorkspaceMessageView
  turns: WorkspaceTurnView[]
  needsMemberSelection: boolean
  routing?: boolean
  cancelledTurns?: WorkspaceTurnView[]
}

export interface WorkspaceStopRequest {
  turnId?: string
}

export interface WorkspaceStopResponse {
  stoppedTurnIds: string[]
  turns: WorkspaceTurnView[]
  cancelledRouteMessageIds?: string[]
}

export interface WorkspaceRetryRequest {
  requestId: string
  turnId: string
}

export interface WorkspaceRetryResponse {
  turn: WorkspaceTurnView
}

export interface WorkspaceHistoryQuery {
  before?: number
  limit?: number
}

export interface WorkspaceHistoryPage {
  messages: WorkspaceMessageView[]
  turns: WorkspaceTurnView[]
  routingMessageIds?: string[]
  nextBefore?: number
  readPosition: number
  files?: WorkspaceFileView[]
  filesRevision?: number
}

export interface WorkspaceMarkReadRequest {
  lastReadSeq: number
}

export interface WorkspaceReadPosition {
  lastReadSeq: number
}

export interface WorkspaceSubscribeOptions {
  detail?: boolean
}

export type WorkspaceStreamEvent =
  | { type: 'list'; workspaces: WorkspaceSummary[] }
  | {
      type: 'snapshot'
      workspaceId: string
      workspace: WorkspaceView
      messages: WorkspaceMessageView[]
      turns: WorkspaceTurnView[]
      routingMessageIds?: string[]
      readPosition: number
      works?: WorkspaceWorkSummary[]
      projectRevision?: number
      files?: WorkspaceFileView[]
      filesRevision?: number
    }
  | {
      type: 'summary'
      workspaceId: string
      /** Instructions are sent to detail subscribers only. */
      workspace: WorkspaceSummary & { instructions?: string }
    }
  | { type: 'message'; workspaceId: string; message: WorkspaceMessageView }
  | { type: 'turn'; workspaceId: string; turn: WorkspaceTurnView }
  | { type: 'turn_delta'; workspaceId: string; turnId: string; delta: string }
  | { type: 'turn_reset'; workspaceId: string; turnId: string }
  | { type: 'route'; workspaceId: string; messageId: string; active: boolean }
  | { type: 'read'; workspaceId: string; readPosition: number }
  | { type: 'work'; workspaceId: string; workId: string; revision: number }
  | { type: 'files'; workspaceId: string; revision: number; sourceWorkIds?: string[] }
  | { type: 'schedule'; workspaceId: string; scheduleId: string }
