import type { WorkspaceStatus } from '../../../protocol.ts'
import type { WorkspaceMessageRecord } from './messaging.ts'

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
