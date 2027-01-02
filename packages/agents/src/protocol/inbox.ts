import type { AvatarChoice } from './avatar.ts'

export interface AttentionItem {
  source: 'execution' | 'contact' | 'approval'
  id: string
  reason: string
  lastProgressAt: number | null
  actions: ('cancel' | 'approve' | 'deny')[]
  toolName?: string
}

export type InboxEventSource = 'user' | 'webhook' | 'schedule' | 'peer' | 'mcp' | 'approval'

export type SessionMode = 'resume' | 'new'

export interface IngestEventRequest {
  requestId: string
  source: InboxEventSource
  content: string
  sessionMode?: SessionMode
  whenBusy?: 'followUp' | 'steer' | 'interrupt'
  metadata?: Record<string, string>
}

export interface IngestEventResponse {
  agentId: string
  eventId: string
  requestId: string
  queued: boolean
}

export type AgentPermissions = 'standard' | 'ask' | 'web'

export interface CreateAgentOverrides {
  agentPermissions?: AgentPermissions
  agentAvatar?: AvatarChoice
}

export interface ChoicePrompt {
  kind: 'question' | 'instructions'
  question: string
  choices: { label: string; detail: string }[]
}

export interface ResolveDeferredCallRequest extends CreateAgentOverrides {
  selected?: number[]
  approvalId: string
  decision: 'approve' | 'deny'
  scope?: 'once' | 'session' | 'always'
  note?: string
}

export interface ResolveDeferredCallResponse {
  approvalId: string
  state: 'approved' | 'denied' | 'expired'
  resumeEventId?: string
}

export interface DeferredCallView {
  prompt?: ChoicePrompt
  approvalId: string
  grantTarget?: string
  toolName: string
  argumentsJson: string
  reason: string
  state: 'pending' | 'approved' | 'denied' | 'consumed' | 'expired'
  operatorNote?: string
  createdAt: number
  expiresAt: number
  decidedAt?: number
}
