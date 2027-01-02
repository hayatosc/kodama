export const WORK_INPUT_LIMIT = 50
export const WORK_CONTEXT_MAX_LENGTH = 8_000
export const WORK_SCHEDULE_MAX_EXECUTIONS = 100

export type WorkStatus =
  | 'queued'
  | 'running'
  | 'waiting_input'
  | 'waiting_approval'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface WorkFollowUpRequest {
  requestId: string
  content: string
  mode: 'followUp' | 'steer'
}
export interface WorkControlRequest {
  requestId: string
}
export interface WorkApprovalDecisionRequest {
  requestId: string
  approvalId: string
  decision: 'approve' | 'deny'
  note?: string
}
export interface WorkAnswerRequest {
  requestId: string
  approvalId: string
  selected?: number[]
}

export type WorkScheduleState = 'active' | 'paused' | 'suspended' | 'cancelled' | 'exhausted'

export interface WorkScheduleCreateRequest {
  requestId: string
  workspaceId: string
  sourceMessageId: string
  assigneeAgentId: string
  title: string
  context?: string
  inputIds?: string[]
  allowedTools?: string[]
  everySeconds: number
  startAt?: number
  maxExecutions?: number
}

export interface WorkScheduleControlRequest {
  requestId: string
  action: 'pause' | 'resume' | 'cancel'
}

export interface WorkScheduleView {
  scheduleId: string
  workspaceId: string
  sourceMessageId: string
  assigneeAgentId: string
  title: string
  context: string
  inputIds: string[]
  allowedTools?: string[]
  everySeconds: number
  startAt: number
  maxExecutions: number
  executions: number
  state: WorkScheduleState
  nextDue?: number
  latestWorkId?: string
  latestRequestId?: string
  latestWorkStatus?: WorkStatus
  createdAt: number
  updatedAt: number
}

export interface WorkStartRequest {
  requestId: string
  workspaceId: string
  sourceMessageId: string
  assigneeAgentId: string
  title: string
  context?: string
  inputIds?: string[]
  allowedTools?: string[]
}

export const WORK_STATUSES = [
  'queued',
  'running',
  'waiting_input',
  'waiting_approval',
  'paused',
  'completed',
  'failed',
  'cancelled',
] as const

export interface WorkspaceWorkSummary {
  workId: string
  workspaceId: string
  assigneeAgentId: string
  title: string
  status: WorkStatus
  sourceMessageId?: string
  reportState?: WorkReportState
  reportMessageId?: string
  revision: number
  updatedAt: number
  link?: string
}

export interface WorkProgressCall {
  approvalId: string
  kind: 'question' | 'approval'
  question?: string
  choices?: { index?: number; label: string; detail: string }[]
  minSelections?: number
  maxSelections?: number
  toolName?: string
  reason?: string
  target?: string
  expiresAt?: number
}

export interface WorkProgressView extends WorkView {
  pending: WorkProgressCall[]
  history: { role: 'user' | 'assistant'; text: string }[]
  retryable?: boolean
}

export type WorkReportState = 'none' | 'pending' | 'published' | 'retryable' | 'rejected'

export interface WorkView {
  workId: string
  allowedTools?: string[]
  workspaceId: string
  sourceAgentId: string
  sourceMessageId: string
  sourceRequestId: string
  assigneeAgentId: string
  title: string
  context: string
  inputIds: string[]
  status: WorkStatus
  submissionId?: number
  error?: string
  reportState?: WorkReportState
  reportMessageId?: string
  reportError?: string
  revision: number
  createdAt: number
  updatedAt: number
}
