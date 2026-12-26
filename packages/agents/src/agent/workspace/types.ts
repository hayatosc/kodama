import type { WorkspaceStatus } from '../../protocol.ts'

export interface WorkspaceState {
  workspaceId: string
  name: string
  instructions: string
  status: WorkspaceStatus
  revision: number
  memberIds: string[]
  createRequestId: string
  createPayloadJson: string
  createdAt: number
  updatedAt: number
  archivedAt: number | null
  lastMessageSeq: number
  readPosition: number
  activeTurnCount: number
}

export interface InitializeWorkspaceInput {
  workspaceId: string
  name: string
  instructions: string
  memberIds: string[]
  requestId: string
  createPayloadJson: string
  createdAt: number
}

export interface UpdateWorkspaceInput {
  requestId: string
  name?: string
  instructions?: string
}

export interface ChangeWorkspaceMembersInput {
  requestId: string
  memberIds: string[]
  expectedMemberIds?: string[]
}

export interface WorkspaceLifecycleInput {
  requestId: string
}

export type WorkspaceActorKind = 'operator' | 'agent' | 'system'

export interface WorkspaceMessageRecord {
  seq: number
  messageId: string
  requestId: string
  payloadHash: string
  actorKind: WorkspaceActorKind
  actorAgentId: string | null
  actorDisplayName: string | null
  actorAvatarJson: string | null
  content: string
  mentions: string[]
  replyToMessageId: string | null
  turnId: string | null
  createdAt: number
}

export type WorkspaceTurnState = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface WorkspaceTurnRecord {
  turnId: string
  messageId: string
  agentId: string
  state: WorkspaceTurnState
  attempt: number
  createdAt: number
  startedAt: number | null
  settledAt: number | null
  error: string | null
  resultMessageId: string | null
  retryOfTurnId: string | null
  partialText: string
}

export interface WorkspaceSendState {
  message: WorkspaceMessageRecord
  turns: WorkspaceTurnRecord[]
  needsMemberSelection: boolean
  created?: boolean
}

export interface WorkspaceStopState {
  stoppedTurnIds: string[]
  turns: WorkspaceTurnRecord[]
}

export interface WorkspaceHistoryState {
  messages: WorkspaceMessageRecord[]
  turns: WorkspaceTurnRecord[]
  nextBefore?: number
  readPosition: number
}

export interface SendWorkspaceMessageInput {
  requestId: string
  content: string
  mentions?: string[]
  replyToMessageId?: string
  timezone?: string
}

export interface StopWorkspaceInput {
  turnId?: string
}

export interface RetryWorkspaceTurnInput {
  requestId: string
  turnId: string
}

export interface WorkspaceHistoryInput {
  before?: number
  limit: number
}

export interface MarkWorkspaceReadInput {
  lastReadSeq: number
}

export interface WorkspaceReplyMessage {
  role: 'user' | 'assistant'
  content: string
  trigger?: boolean
}

export interface WorkspaceReplyReference {
  messageId: string
  actorKind: WorkspaceActorKind
  actorName: string | null
  content: string
}

export interface WorkspaceReplyRequest {
  workspaceId: string
  turnId: string
  workspaceName: string
  instructions: string
  actorKind: WorkspaceActorKind
  messages: WorkspaceReplyMessage[]
  replyTo?: WorkspaceReplyReference
  timezone?: string
}

export interface WorkspaceReplyResponse {
  text: string
  stopReason: string
  errorMessage?: string
}
