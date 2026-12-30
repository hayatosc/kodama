import type {
  WorkspaceMessageFile,
  WorkspaceParticipation,
  WorkspaceStatus,
} from '../../protocol.ts'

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
  membershipGeneration: number
  participations: Record<string, WorkspaceParticipation>
  memberGenerations: Record<string, number>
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

export interface SetWorkspaceMemberParticipationInput {
  requestId: string
  agentId: string
  participation: WorkspaceParticipation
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
  workId?: string
  actorKind: WorkspaceActorKind
  actorAgentId: string | null
  actorDisplayName: string | null
  actorAvatarJson: string | null
  content: string
  context: string | null
  files: WorkspaceMessageFile[]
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
  fileIds?: string[]
  mentions?: string[]
  everyone?: boolean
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
  context?: string
  trigger?: boolean
  primary?: { name: string; agentId: string | null; excerpt: string }
}

export interface WorkspaceReplyReference {
  messageId: string
  actorKind: WorkspaceActorKind
  actorName: string | null
  content: string
}

export interface WorkspaceReplyFile {
  artifactId: string
  filename: string
  mediaType: string
  size: number
  sharedAt: number
  sharedBy: 'owner' | 'member'
}

export interface WorkspaceReplyRequest {
  workspaceId: string
  turnId: string
  messageId: string
  messageSeq: number
  workspaceName: string
  instructions: string
  actorKind: WorkspaceActorKind
  /** What the owner wrote, without the labels that `messages` adds. */
  ownerText?: string
  messages: WorkspaceReplyMessage[]
  /** URLs the owner wrote. A member may open these, but not one that only a peer wrote. */
  ownerUrls?: readonly string[]
  /** The newest files shared in the workspace. A member may read only these. */
  files?: readonly WorkspaceReplyFile[]
  replyTo?: WorkspaceReplyReference
  answeredBy?: readonly string[]
  /** The message names this member, so it always answers. */
  mentioned?: boolean
  timezone?: string
  optional?: boolean
}

export interface WorkspaceReplyResponse {
  text: string
  /** The member had nothing to add, and may leave it at that. */
  declined?: true
  stopReason: string
  errorMessage?: string
}

export interface WorkspaceRouteMember {
  agentId: string
  displayName: string
  description: string
  participation: WorkspaceParticipation
  status: string
}

export interface WorkspaceRouteMessage {
  seq: number
  actorKind: WorkspaceActorKind
  actorName: string | null
  content: string
}

export interface WorkspaceRouteRequest {
  workspaceId: string
  messageId: string
  workspaceName: string
  instructions: string
  content: string
  recentMessages: WorkspaceRouteMessage[]
  members: WorkspaceRouteMember[]
}

export interface WorkspaceRouteResponse {
  text: string
  stopReason: string
  errorMessage?: string
}

export interface WorkspaceExtractionEntrySource {
  actorKind: 'operator' | 'agent'
  actorAgentId: string | null
  mentions: string[]
  everyone: boolean
  replyToMessageId: string | null
}

export interface WorkspaceExtractionEntry {
  id: number
  role: 'user' | 'peer'
  text: string
  source: WorkspaceExtractionEntrySource
}

export interface WorkspaceExtractionPage {
  entries: WorkspaceExtractionEntry[]
  through: number
  end: boolean
}

export interface WorkspaceExtractionMember {
  agentId: string
  displayName: string
  status: string
  participation: WorkspaceParticipation
}

export interface WorkspaceExtractionContext {
  workspaceId: string
  status: WorkspaceState['status']
  /** Whether an active member allows automatic extraction, so that anything could be saved. */
  extracts: boolean
  name: string
  instructions: string
  sharedSpaces: string[]
  members: WorkspaceExtractionMember[]
}

export interface WorkspaceEvidenceSource {
  seq: number
  messageId: string
  content: string
  actorKind: 'operator'
  actorAgentId: string | null
  mentions: string[]
  everyone: boolean
  replyToMessageId: string | null
  createdAt: number
}

export interface WorkspaceEvidenceQuote {
  seq: number
  messageId: string
  content: string
}

export interface WorkspaceWorkSource {
  workspaceId: string
  status: WorkspaceStatus
  revision: number
  membershipGeneration: number
  memberIds: string[]
  memberGenerations: Record<string, number>
  message: {
    messageId: string
    content: string
    actorKind: 'operator' | 'agent' | 'system'
    actorAgentId: string | null
    createdAt: number
  }
}

export interface WorkspaceWorkLink {
  workId: string
  workspaceId: string
  assigneeAgentId: string
  memberGeneration: number
  title: string
  status: string
  revision: number
  updatedAt: number
}

export interface WorkspaceWorkReportInput {
  workId: string
  receipt: string
  messageId: string
  workspaceId: string
  authorAgentId: string
  authorDisplayName: string
  memberGeneration: number
  sourceMessageId: string
  content: string
  payloadHash: string
  expectedRevision: number
  createdAt: number
}

export interface WorkspaceWorkReportResult {
  created: boolean
  message: WorkspaceMessageRecord
}
