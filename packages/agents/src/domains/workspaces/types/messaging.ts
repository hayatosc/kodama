import type { WorkspaceActorKind } from './state.ts'

export interface WorkspaceMessageRecord {
  seq: number
  messageId: string
  requestId: string
  payloadHash: string
  workId?: string
  actorKind: WorkspaceActorKind
  actorAgentId: string | null
  actorDisplayName: string | null
  actorAvatarJson: string | null
  content: string
  context: string | null
  mentions: string[]
  everyone: boolean
  silence: boolean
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
  roundId: string
  slot: number
  memberGeneration: number
  optional: boolean
  declined: boolean
}

export interface WorkspaceSendState {
  message: WorkspaceMessageRecord
  turns: WorkspaceTurnRecord[]
  needsMemberSelection: boolean
  created: boolean
  routing: boolean
  cancelledTurns?: WorkspaceTurnRecord[]
}

export interface WorkspaceStopState {
  stoppedTurnIds: string[]
  turns: WorkspaceTurnRecord[]
  cancelledRouteMessageIds?: string[]
}

export interface WorkspaceHistoryState {
  messages: WorkspaceMessageRecord[]
  turns: WorkspaceTurnRecord[]
  routingMessageIds: string[]
  nextBefore?: number
  readPosition: number
}

export interface SendWorkspaceMessageInput {
  requestId: string
  content: string
  context?: string
  previousContext?: string
  mentions?: string[]
  everyone?: boolean
  replyToMessageId?: string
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
