import type { WorkspaceParticipation } from '../../../protocol.ts'
import type { WorkspaceState } from './state.ts'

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
