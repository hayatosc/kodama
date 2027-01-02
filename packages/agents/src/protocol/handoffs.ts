export type HandoffRewrite = {
  handoffKey: string
  expectedRevision: number
  selectedWorkspaceId?: string
}

export type HandoffState = 'proposed' | 'sending' | 'opened' | 'sent' | 'dismissed' | 'failed'
export type HandoffAction = 'open' | 'send'

export interface HandoffNewWorkspace {
  name: string
  instructions?: string
  memberIds: string[]
}

export interface HandoffDestination {
  workspaceId: string
  revision: number
  name: string
  instructions: string
  memberIds: string[]
  updatedAt: number
}

export interface HandoffView {
  handoffKey: string
  state: HandoffState
  action: HandoffAction
  sourceAgentId: string
  sourceRequestId: string
  sourceSubmissionIds: string[]
  sourceLink?: string
  mainAgentId: string
  mainGeneration: number
  candidateWorkspaceIds: string[]
  selectedWorkspaceId?: string
  newWorkspace?: HandoffNewWorkspace
  requestText: string
  summary?: string
  resultWorkspaceId?: string
  resultMessageId?: string
  destinationLink?: string
  needsMemberSelection?: boolean
  error?: string
  revision: number
  createdAt: number
  updatedAt: number
}

export interface HandoffProposalInput {
  action: HandoffAction
  requestText: string
  summary?: string
  workspaceIds?: string[]
  selectedWorkspaceId?: string
  newWorkspace?: {
    name: string
    instructions?: string
    memberIds?: string[]
  }
}

export interface HandoffUpdateRequest {
  expectedRevision: number
  action?: HandoffAction
  requestText?: string
  summary?: string
  workspaceIds?: string[]
  selectedWorkspaceId?: string
  newWorkspace?: {
    name: string
    instructions?: string
    memberIds?: string[]
  }
}

export interface HandoffConfirmRequest {
  expectedRevision?: number
  selectedWorkspaceId?: string
  explicitInput?: boolean
}

export interface HandoffDismissRequest {
  expectedRevision?: number
}

export interface HandoffRetryRequest {
  expectedRevision?: number
}
