import { fn } from 'storybook/test'
import { view, workspaceId } from './fixtures.js'
import type { HandoffView } from '@kodama/agents/protocol'

const handoffBase: HandoffView = {
  handoffKey: 'handoff-story-1',
  state: 'proposed',
  action: 'open',
  sourceAgentId: workspaceId,
  sourceRequestId: 'request-story-1',
  sourceSubmissionIds: ['request-story-1'],
  mainAgentId: workspaceId,
  mainGeneration: 1,
  candidateWorkspaceIds: [],
  requestText: '次の比較を進める',
  revision: 1,
  createdAt: 1,
  updatedAt: 1,
}

const emptyHandoffs: HandoffView[] = []

export const handoffsForRequests = fn(() => ({
  current: emptyHandoffs,
  refresh: fn(async () => undefined),
}))
export const handoffDestination = fn((id: string) => ({
  current:
    id === view.workspaceId
      ? { ...view, memberIds: view.members.map((member) => member.agentId) }
      : null,
  refresh: fn(async () => undefined),
}))
export const updateHandoff = fn(
  async (input: Partial<HandoffView> & { expectedRevision: number }) => ({
    ...handoffBase,
    ...input,
    state: 'proposed' as const,
    revision: input.expectedRevision + 1,
  }),
)
export const confirmHandoff = fn(async () => ({
  ...handoffBase,
  state: 'sent' as const,
  resultWorkspaceId: workspaceId,
  resultMessageId: 'm1',
  destinationLink: `/workspaces/${workspaceId}?message=m1`,
}))
export const dismissHandoff = fn(async () => ({
  ...handoffBase,
  state: 'dismissed' as const,
  revision: 2,
}))
export const retryHandoff = fn(async () => ({
  ...handoffBase,
  state: 'sent' as const,
  resultWorkspaceId: workspaceId,
  resultMessageId: 'm1',
  destinationLink: `/workspaces/${workspaceId}?message=m1`,
}))
