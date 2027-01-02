import type { WorkspaceActorKind } from './state.ts'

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

export interface WorkspaceReplyRequest {
  workspaceId: string
  turnId: string
  workspaceName: string
  instructions: string
  actorKind: WorkspaceActorKind
  messages: WorkspaceReplyMessage[]
  replyTo?: WorkspaceReplyReference
  optional?: boolean
}

export interface WorkspaceReplyResponse {
  text: string
  stopReason: string
  errorMessage?: string
}
