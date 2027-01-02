import type {
  WorkspaceMessageView,
  WorkspaceSummary,
  WorkspaceTurnView,
  WorkspaceView,
} from '@kodama/agents/protocol'

export const workspaceId = '019abf00-0000-7000-8000-000000000010'
export const researchId = '019abf00-0000-7000-8000-000000000011'
export const reviewerId = '019abf00-0000-7000-8000-000000000012'

export const view: WorkspaceView = {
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

export const message: WorkspaceMessageView = {
  seq: 1,
  messageId: 'm1',
  requestId: 'r1',
  actor: { kind: 'operator' },
  content: '確認',
  mentions: [],
  createdAt: 1,
}

export const turn: WorkspaceTurnView = {
  turnId: 't1',
  messageId: 'm1',
  agentId: researchId,
  state: 'pending',
  attempt: 1,
  createdAt: 1,
}

export const summary: WorkspaceSummary = {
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
