import { fn } from 'storybook/test'
import { researchId, workspaceId } from './fixtures.js'
import type { WorkScheduleView } from '@kodama/agents/protocol'

const workSummary = {
  workId: '019abf00-0000-7000-8000-000000000050',
  workspaceId,
  assigneeAgentId: researchId,
  title: '比較の続き',
  status: 'running' as const,
  revision: 1,
  updatedAt: 1,
  link: `/workspaces/${workspaceId}?work=019abf00-0000-7000-8000-000000000050`,
}
const workProgressView = {
  workId: workSummary.workId,
  workspaceId,
  sourceAgentId: researchId,
  sourceMessageId: 'm1',
  sourceRequestId: 'request-story-1',
  assigneeAgentId: researchId,
  title: workSummary.title,
  context: '比較の続き',
  inputIds: [],
  status: 'running' as const,
  revision: 1,
  createdAt: 1,
  updatedAt: 1,
  pending: [],
  history: [{ role: 'user' as const, text: '比較の続き' }],
}
export const workspaceWorks = fn(() => ({
  current: [workSummary],
  refresh: fn(async () => undefined),
}))
export const workProgress = fn(() => ({
  current: workProgressView,
  refresh: fn(async () => undefined),
}))
const workView = {
  workId: workProgressView.workId,
  workspaceId: workProgressView.workspaceId,
  sourceAgentId: workProgressView.sourceAgentId,
  sourceMessageId: workProgressView.sourceMessageId,
  sourceRequestId: workProgressView.sourceRequestId,
  assigneeAgentId: workProgressView.assigneeAgentId,
  title: workProgressView.title,
  context: workProgressView.context,
  inputIds: workProgressView.inputIds,
  status: workProgressView.status,
  revision: workProgressView.revision,
  createdAt: workProgressView.createdAt,
  updatedAt: workProgressView.updatedAt,
}
const resolvedDecision = { approvalId: 'approval-1', state: 'approved' as const }
export const startWork = fn(async () => workView)
const emptySchedules: WorkScheduleView[] = []
export const workSchedules = fn(() => ({
  current: emptySchedules,
  refresh: fn(async () => undefined),
  error: undefined,
}))
const scheduleView: WorkScheduleView = {
  scheduleId: 'schedule-story-1',
  workspaceId: '019abf00-0000-7000-8000-000000000010',
  sourceMessageId: 'message-story-1',
  assigneeAgentId: '019abf00-0000-7000-8000-000000000011',
  title: '定期確認',
  context: '',
  inputIds: [],
  everySeconds: 86400,
  startAt: 0,
  maxExecutions: 100,
  executions: 0,
  state: 'active',
  createdAt: 0,
  updatedAt: 0,
}
export const createWorkSchedule = fn(async () => scheduleView)
export const controlWorkSchedule = fn(async () => scheduleView)
export const followUpWork = fn(async () => workView)
export const pauseWork = fn(async () => ({ ...workView, status: 'paused' as const }))
export const resumeWork = fn(async () => workView)
export const stopWork = fn(async () => ({ ...workView, status: 'cancelled' as const }))
export const retryWork = fn(async () => workView)
export const resolveWorkApproval = fn(async () => resolvedDecision)
export const answerWork = fn(async () => resolvedDecision)
