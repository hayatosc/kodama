import type { LocalDb } from '../object-storage/db.ts'
import {
  activeWorkspaceTurns,
  archiveWorkspace,
  cancelOrphanOptionalTurns,
  changeWorkspaceMembers,
  pendingWorkspaceRoutes,
  restoreWorkspace,
  setWorkspaceMemberParticipation,
  updateWorkspace,
  workspaceMembersReplay,
  workspaceProjectionPendingRevision,
  workspaceRoute,
  workspaceSnapshot,
  workspaceTurn,
} from './storage/workspace.ts'
import type {
  ChangeWorkspaceMembersInput,
  SetWorkspaceMemberParticipationInput,
  UpdateWorkspaceInput,
  WorkspaceLifecycleInput,
  WorkspaceState,
  WorkspaceTurnRecord,
} from './types.ts'

interface WorkspaceLifecycleDeps {
  local: Promise<LocalDb>
  beforeMutation: () => Promise<void>
  publishRoute: (workspaceId: string, messageId: string, active: boolean) => void
  publishTurn: (workspaceId: string, turn: WorkspaceTurnRecord) => void
  abortMemberReply: (agentId: string, turnId: string) => Promise<void>
  suspendIneligibleWorkSchedules: (db: LocalDb, state: WorkspaceState) => void
  project: (state: WorkspaceState) => Promise<void>
  scheduleExtraction: (workspaceId: string) => Promise<void>
}

export function createWorkspaceLifecycle(deps: WorkspaceLifecycleDeps) {
  async function update(input: UpdateWorkspaceInput): Promise<WorkspaceState> {
    await deps.beforeMutation()
    const state = updateWorkspace(await deps.local, input, Date.now())
    await deps.project(state)
    return state
  }

  async function membersReplay(input: ChangeWorkspaceMembersInput): Promise<WorkspaceState | null> {
    const local = await deps.local
    const replayed = workspaceMembersReplay(local, input)
    if (replayed === undefined) return null
    if (workspaceProjectionPendingRevision(local) !== 0) await deps.project(replayed)
    return replayed
  }

  async function changeMembers(input: ChangeWorkspaceMembersInput): Promise<WorkspaceState> {
    await deps.beforeMutation()
    const db = await deps.local
    const active = activeWorkspaceTurns(db)
    const pendingRoutes = pendingWorkspaceRoutes(db)
    const state = changeWorkspaceMembers(db, input, Date.now())
    for (const messageId of pendingRoutes) {
      const route = workspaceRoute(db, messageId)
      if (route === undefined || (route.state !== 'selecting' && route.state !== 'planning')) {
        deps.publishRoute(state.workspaceId, messageId, false)
      }
    }
    for (const turn of active) {
      if (!input.memberIds.includes(turn.agentId)) {
        const updated = workspaceTurn(db, turn.turnId)
        if (updated !== undefined) deps.publishTurn(state.workspaceId, updated)
        await deps.abortMemberReply(turn.agentId, turn.turnId)
      }
    }
    const cancelledOptional = cancelOrphanOptionalTurns(db, Date.now())
    for (const turn of cancelledOptional) {
      deps.publishTurn(state.workspaceId, turn)
      await deps.abortMemberReply(turn.agentId, turn.turnId)
    }
    const finalState = cancelledOptional.length > 0 ? workspaceSnapshot(db) : state
    deps.suspendIneligibleWorkSchedules(db, finalState)
    await deps.project(finalState)
    return finalState
  }

  async function setMemberParticipation(
    input: SetWorkspaceMemberParticipationInput,
  ): Promise<WorkspaceState> {
    await deps.beforeMutation()
    const state = setWorkspaceMemberParticipation(await deps.local, input, Date.now())
    await deps.project(state)
    return state
  }

  async function archive(input: WorkspaceLifecycleInput): Promise<WorkspaceState> {
    await deps.beforeMutation()
    const db = await deps.local
    const active = activeWorkspaceTurns(db)
    const pendingRoutes = pendingWorkspaceRoutes(db)
    const state = archiveWorkspace(db, input, Date.now())
    for (const turn of active) {
      const updated = workspaceTurn(db, turn.turnId)
      if (updated !== undefined) deps.publishTurn(state.workspaceId, updated)
      await deps.abortMemberReply(turn.agentId, turn.turnId)
    }
    for (const messageId of pendingRoutes) deps.publishRoute(state.workspaceId, messageId, false)
    deps.suspendIneligibleWorkSchedules(db, state)
    await deps.project(state)
    return state
  }

  async function restore(input: WorkspaceLifecycleInput): Promise<WorkspaceState> {
    await deps.beforeMutation()
    const state = restoreWorkspace(await deps.local, input, Date.now())
    await deps.project(state)
    await deps.scheduleExtraction(state.workspaceId)
    return state
  }

  return { update, membersReplay, changeMembers, setMemberParticipation, archive, restore }
}
