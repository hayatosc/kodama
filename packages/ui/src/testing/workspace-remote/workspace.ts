import { fn } from 'storybook/test'
import { message, summary, turn, view } from './fixtures.js'
import type {
  ChangeWorkspaceMembersRequest,
  UpdateWorkspaceRequest,
  WorkspaceSendRequest,
  WorkspaceView,
} from '@kodama/agents/protocol'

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
export const workspaceHistory = fn(() => ({
  current: { messages: [], turns: [], readPosition: 0 },
  refresh: fn(async () => undefined),
}))
export const workspaceRoomRemote = async () => ({ markWorkspaceRead, workspaceHistory })
export const workspace = Object.assign(
  fn(() => ({
    current: { agents: [], workspaces: [summary], operator: { email: 'operator@example.com' } },
  })),
  {
    refresh: fn(async () => undefined),
  },
)
