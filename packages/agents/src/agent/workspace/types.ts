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
