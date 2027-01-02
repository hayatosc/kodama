import type { WorkspaceParticipation, WorkspaceStatus } from '../../../protocol.ts'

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
