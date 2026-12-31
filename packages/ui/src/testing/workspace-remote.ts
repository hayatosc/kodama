import { fn } from 'storybook/test'
import { SvelteMap } from 'svelte/reactivity'
import type { UploadOptions } from '#shared/api/upload.js'
import type {
  ChangeWorkspaceMembersRequest,
  HandoffView,
  UpdateWorkspaceRequest,
  WorkspaceSendRequest,
  WorkspaceFileView,
  WorkspaceMemoryPage,
  WorkspaceMessageView,
  WorkspaceSummary,
  WorkspaceTurnView,
  WorkspaceView,
  WorkProgressView,
  WorkScheduleView,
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
export const updateWorkspace = fn(async (_request: UpdateWorkspaceRequest) => view)
export const changeWorkspaceMembers = fn(async (_request: ChangeWorkspaceMembersRequest) => view)
export const archiveWorkspace = fn(async () => ({ ...view, status: 'archived' as const }))
export const restoreWorkspace = fn(async () => view)
export const sendWorkspaceMessage = fn(async (_request: WorkspaceSendRequest) => ({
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

const memoryPage: WorkspaceMemoryPage = {
  memories: [
    {
      memoryId: 'mem-room-1',
      scope: `workspace:${workspaceId}`,
      scopeKind: 'workspace',
      kind: 'instruction',
      content: 'この比較では企業向け専用製品を除外する。',
      origin: 'extraction',
      importance: 0.8,
      pinned: false,
      required: false,
      overrides: false,
      observedAt: 1,
      createdAt: 1,
      revision: 1,
      source: {
        kind: 'workspace',
        id: workspaceId,
        entries: { from: 1, to: 2 },
        actorKind: 'operator',
        mentions: [researchId],
        everyone: false,
        replyToMessageId: null,
        available: true,
      },
    },
    {
      memoryId: 'mem-shared-1',
      scope: 'shared:global',
      scopeKind: 'shared',
      kind: 'instruction',
      content: 'チーム全体のレポートは日本語で書く。',
      origin: 'extraction',
      importance: 0.9,
      pinned: false,
      required: false,
      overrides: false,
      observedAt: 1,
      createdAt: 1,
      revision: 1,
      source: {
        kind: 'workspace',
        id: workspaceId,
        entries: { from: 1, to: 1 },
        actorKind: 'operator',
        mentions: [],
        everyone: true,
        replyToMessageId: null,
        available: true,
      },
    },
    {
      memoryId: 'mem-agent-1',
      scope: `agent:${researchId}`,
      scopeKind: 'agent',
      kind: 'fact',
      content: 'レポートは箇条書きで簡潔に書く。',
      origin: 'extraction',
      importance: 0.7,
      pinned: false,
      required: false,
      overrides: false,
      observedAt: 1,
      createdAt: 1,
      revision: 1,
      source: {
        kind: 'agent',
        id: researchId,
        entries: { from: 3, to: 3 },
        actorKind: 'operator',
        mentions: [researchId],
        everyone: false,
        replyToMessageId: null,
        available: true,
      },
    },
  ],
}
const memoryPages = new SvelteMap([[workspaceId, memoryPage]])
export function reviseWorkspaceMemory(memoryId: string, content: string): void {
  const memories = memoryPage.memories.map((memory) =>
    memory.memoryId === memoryId ? { ...memory, content } : memory,
  )
  memoryPages.set(workspaceId, { ...memoryPage, memories })
}
export function resetWorkspaceMemories(): void {
  memoryPages.set(workspaceId, memoryPage)
}
export const workspaceMemories = fn(() => ({
  get current() {
    return memoryPages.get(workspaceId)
  },
  refresh: fn(async () => undefined),
}))
export const mutateWorkspaceMemory = fn(async () => ({ status: 'applied' as const }))

export const openWorkspaceMemorySource = fn(async ({ memoryId }: { memoryId: string }) => {
  if (memoryId === 'mem-agent-1') {
    return {
      available: true,
      quote: '企業向け専用製品は対象外です。',
      conversationName: 'research との個別の会話',
      seq: 3,
      messageId: 'mem-agent-source',
    }
  }
  if (memoryId === 'mem-shared-1') {
    return {
      available: true,
      quote: '全員が日本語で報告する。',
      conversationName: '研究ルーム',
      seq: 1,
      messageId: 'mem-shared-source',
    }
  }
  return {
    available: true,
    quote: 'この比較では企業向け専用製品を除外する。',
    conversationName: '研究ルーム',
    seq: 1,
    messageId: 'mem-workspace-source',
  }
})

export const loadWorkspaceMemories = fn(async () => ({ memories: [] }))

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
export const workProgressView: WorkProgressView = {
  workId: workSummary.workId,
  workspaceId,
  sourceAgentId: researchId,
  sourceMessageId: 'm1',
  sourceRequestId: 'request-story-1',
  assigneeAgentId: researchId,
  title: workSummary.title,
  context: '比較の続き',
  inputIds: [],
  status: 'running',
  revision: 1,
  createdAt: 1,
  updatedAt: 1,
  pending: [],
  history: [{ role: 'user', text: '比較の続き' }],
}
export const workspaceWorks = fn(() => ({
  current: [workSummary],
  refresh: fn(async () => undefined),
}))
export const workProgress = fn(() => ({
  current: workProgressView,
  error: undefined,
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

export const workspaceFiles = fn(() => ({ current: [], refresh: fn(async () => undefined) }))
const emptyWorkFiles: WorkspaceFileView[] = []
export const workspaceWorkFiles = fn(() => ({
  current: emptyWorkFiles,
  refresh: fn(async () => undefined),
}))
export const uploadedFile: WorkspaceFileView = {
  fileId: 'file-1',
  workspaceId,
  sourceKind: 'operator' as const,
  filename: 'note.txt',
  mediaType: 'text/plain',
  size: 1,
  state: 'ready' as const,
  createdAt: 1,
  expiresAt: Date.now() + 86_400_000,
}
export const uploadWorkspaceFile = fn(
  async (_file: unknown, _options?: UploadOptions): Promise<WorkspaceFileView> => uploadedFile,
)
export const workspaceFile = fn(() => ({
  current: null,
  refresh: fn(async () => undefined),
}))
export const previewWorkspaceFile = fn(async () => null)
export const downloadWorkspaceFile = fn(async () => ({
  bytes: new TextEncoder().encode('file'),
  mediaType: 'text/plain',
}))
export const deleteWorkspaceFile = fn(async () => undefined)
export const importWorkspaceDmArtifact = fn(async () => ({
  fileId: 'file-2',
  workspaceId,
  sourceKind: 'dm_import' as const,
  filename: 'dm.txt',
  mediaType: 'text/plain',
  size: 1,
  state: 'ready' as const,
  createdAt: 1,
  expiresAt: Date.now() + 86_400_000,
}))
export const agentArtifacts = fn(() => ({ current: [], refresh: fn(async () => undefined) }))
export const uploadAttachment = fn(async () => ({
  artifactId: '019f7d30-0000-7000-8000-000000000001',
  filename: 'note.txt',
  size: 1,
}))
