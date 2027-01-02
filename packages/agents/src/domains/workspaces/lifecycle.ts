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

export class WorkspaceLifecycle {
  readonly #deps: WorkspaceLifecycleDeps

  constructor(deps: WorkspaceLifecycleDeps) {
    this.#deps = deps
  }

  async update(input: UpdateWorkspaceInput): Promise<WorkspaceState> {
    await this.#deps.beforeMutation()
    const state = updateWorkspace(await this.#deps.local, input, Date.now())
    await this.#deps.project(state)
    return state
  }

  async membersReplay(input: ChangeWorkspaceMembersInput): Promise<WorkspaceState | null> {
    const local = await this.#deps.local
    const replayed = workspaceMembersReplay(local, input)
    if (replayed === undefined) return null
    if (workspaceProjectionPendingRevision(local) !== 0) await this.#deps.project(replayed)
    return replayed
  }

  async changeMembers(input: ChangeWorkspaceMembersInput): Promise<WorkspaceState> {
    await this.#deps.beforeMutation()
    const db = await this.#deps.local
    const active = activeWorkspaceTurns(db)
    const pendingRoutes = pendingWorkspaceRoutes(db)
    const state = changeWorkspaceMembers(db, input, Date.now())
    for (const messageId of pendingRoutes) {
      const route = workspaceRoute(db, messageId)
      if (route === undefined || (route.state !== 'selecting' && route.state !== 'planning')) {
        this.#deps.publishRoute(state.workspaceId, messageId, false)
      }
    }
    for (const turn of active) {
      if (!input.memberIds.includes(turn.agentId)) {
        const updated = workspaceTurn(db, turn.turnId)
        if (updated !== undefined) this.#deps.publishTurn(state.workspaceId, updated)
        await this.#deps.abortMemberReply(turn.agentId, turn.turnId)
      }
    }
    const cancelledOptional = cancelOrphanOptionalTurns(db, Date.now())
    for (const turn of cancelledOptional) {
      this.#deps.publishTurn(state.workspaceId, turn)
      await this.#deps.abortMemberReply(turn.agentId, turn.turnId)
    }
    const finalState = cancelledOptional.length > 0 ? workspaceSnapshot(db) : state
    this.#deps.suspendIneligibleWorkSchedules(db, finalState)
    await this.#deps.project(finalState)
    return finalState
  }

  async setMemberParticipation(
    input: SetWorkspaceMemberParticipationInput,
  ): Promise<WorkspaceState> {
    await this.#deps.beforeMutation()
    const state = setWorkspaceMemberParticipation(await this.#deps.local, input, Date.now())
    await this.#deps.project(state)
    return state
  }

  async archive(input: WorkspaceLifecycleInput): Promise<WorkspaceState> {
    await this.#deps.beforeMutation()
    const db = await this.#deps.local
    const active = activeWorkspaceTurns(db)
    const pendingRoutes = pendingWorkspaceRoutes(db)
    const state = archiveWorkspace(db, input, Date.now())
    for (const turn of active) {
      const updated = workspaceTurn(db, turn.turnId)
      if (updated !== undefined) this.#deps.publishTurn(state.workspaceId, updated)
      await this.#deps.abortMemberReply(turn.agentId, turn.turnId)
    }
    for (const messageId of pendingRoutes)
      this.#deps.publishRoute(state.workspaceId, messageId, false)
    this.#deps.suspendIneligibleWorkSchedules(db, state)
    await this.#deps.project(state)
    return state
  }

  async restore(input: WorkspaceLifecycleInput): Promise<WorkspaceState> {
    await this.#deps.beforeMutation()
    const state = restoreWorkspace(await this.#deps.local, input, Date.now())
    await this.#deps.project(state)
    await this.#deps.scheduleExtraction(state.workspaceId)
    return state
  }
}
