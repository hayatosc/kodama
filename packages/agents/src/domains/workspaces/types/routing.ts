import type { WorkspaceParticipation } from '../../../protocol.ts'
import type { WorkspaceActorKind } from './state.ts'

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
