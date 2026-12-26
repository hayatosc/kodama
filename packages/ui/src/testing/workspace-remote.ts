import { fn } from 'storybook/test'
import type {
  WorkspaceMessageView,
  WorkspaceSummary,
  WorkspaceTurnView,
  WorkspaceView,
} from '@kodama/agents/protocol'

const workspaceId = '019abf00-0000-7000-8000-000000000010'
const researchId = '019abf00-0000-7000-8000-000000000011'
const reviewerId = '019abf00-0000-7000-8000-000000000012'

const view: WorkspaceView = {
  workspaceId,
  name: '研究メンバー',
  status: 'active',
  members: [
    { agentId: researchId, displayName: 'research', status: 'active', participation: 'normal' },
    { agentId: reviewerId, displayName: 'reviewer', status: 'active', participation: 'normal' },
  ],
  revision: 1,
  lastMessageSeq: 0,
  unreadCount: 0,
  working: false,
  createdAt: 1,
  updatedAt: 2,
  instructions: '根拠を添えて簡潔に返す。',
}

const message: WorkspaceMessageView = {
  seq: 1,
  messageId: 'm1',
  requestId: 'r1',
  actor: { kind: 'operator' },
  content: '確認',
  mentions: [],
  createdAt: 1,
}

const turn: WorkspaceTurnView = {
  turnId: 't1',
  messageId: 'm1',
  agentId: researchId,
  state: 'pending',
  attempt: 1,
  createdAt: 1,
}

const summary: WorkspaceSummary = {
  workspaceId,
  name: view.name,
  status: view.status,
  members: view.members,
  revision: view.revision,
  lastMessageSeq: view.lastMessageSeq,
  unreadCount: view.unreadCount,
  working: view.working,
  createdAt: view.createdAt,
  updatedAt: view.updatedAt,
}

export const createWorkspace = fn(async () => view)
export const updateWorkspace = fn(async () => view)
export const changeWorkspaceMembers = fn(async () => view)
export const archiveWorkspace = fn(async () => ({ ...view, status: 'archived' as const }))
export const restoreWorkspace = fn(async () => view)
export const sendWorkspaceMessage = fn(async () => ({
  message,
  turns: [turn],
  needsMemberSelection: false,
  routing: false,
}))
export const setWorkspaceMemberParticipation = fn(
  async (input: {
    agentId: string
    participation: WorkspaceView['members'][number]['participation']
  }) => ({
    ...view,
    members: view.members.map((member) =>
      member.agentId === input.agentId ? { ...member, participation: input.participation } : member,
    ),
  }),
)
export const stopWorkspace = fn(async () => ({
  stoppedTurnIds: [turn.turnId],
  turns: [{ ...turn, state: 'cancelled' as const }],
}))
export const retryWorkspaceTurn = fn(async () => ({ turn }))
export const markWorkspaceRead = fn(async () => ({ lastReadSeq: 1 }))
export const workspace = Object.assign(
  fn(() => ({ current: { workspaces: [summary] } })),
  {
    refresh: fn(async () => undefined),
  },
)
