import { DurableObject } from 'cloudflare:workers'
import type { AgentEnv } from '../../env.ts'
import { projectWorkspaceDirectory } from '../../control-plane/workspace.repository.ts'
import { openLocalDb } from '../local-db/local.ts'
import type { LocalDb } from '../local-db/local.ts'
import {
  archiveWorkspace,
  changeWorkspaceMembers,
  clearWorkspaceProjectionPending,
  initializeWorkspace,
  restoreWorkspace,
  updateWorkspace,
  workspaceMembersReplay,
  workspaceProjectionPendingRevision,
  workspaceSnapshot,
} from '../local-db/workspace.repository.ts'
import type {
  ChangeWorkspaceMembersInput,
  InitializeWorkspaceInput,
  UpdateWorkspaceInput,
  WorkspaceLifecycleInput,
  WorkspaceState,
} from './types.ts'

const PROJECTION_RETRY_MS = 5_000

export class WorkspaceObject extends DurableObject<AgentEnv> {
  readonly #local: Promise<LocalDb>

  constructor(ctx: DurableObjectState, env: AgentEnv) {
    super(ctx, env)
    this.#local = openLocalDb(ctx.storage)
  }

  async #project(state: WorkspaceState): Promise<void> {
    try {
      await projectWorkspaceDirectory(this.env.MANAGEMENT_DB, state)
      clearWorkspaceProjectionPending(await this.#local, state.revision)
    } catch (error) {
      await this.ctx.storage.setAlarm(Date.now() + PROJECTION_RETRY_MS)
      throw error
    }
  }

  async #beforeMutation(): Promise<void> {
    await this.ctx.storage.setAlarm(Date.now() + PROJECTION_RETRY_MS)
  }

  async alarm(): Promise<void> {
    if (workspaceProjectionPendingRevision(await this.#local) === 0) return
    try {
      await this.#project(workspaceSnapshot(await this.#local))
    } catch {
      await this.ctx.storage.setAlarm(Date.now() + PROJECTION_RETRY_MS)
    }
  }

  async initializeWorkspace(input: InitializeWorkspaceInput): Promise<WorkspaceState> {
    await this.#beforeMutation()
    const state = initializeWorkspace(await this.#local, input)
    await this.#project(state)
    return state
  }

  async workspaceState(): Promise<WorkspaceState> {
    await this.#beforeMutation()
    const state = workspaceSnapshot(await this.#local)
    await this.#project(state)
    return state
  }

  async updateWorkspace(input: UpdateWorkspaceInput): Promise<WorkspaceState> {
    await this.#beforeMutation()
    const state = updateWorkspace(await this.#local, input, Date.now())
    await this.#project(state)
    return state
  }

  async workspaceMembersReplay(input: ChangeWorkspaceMembersInput): Promise<WorkspaceState | null> {
    const local = await this.#local
    const replayed = workspaceMembersReplay(local, input)
    if (replayed === undefined) return null
    if (workspaceProjectionPendingRevision(local) !== 0) await this.#project(replayed)
    return replayed
  }

  async changeWorkspaceMembers(input: ChangeWorkspaceMembersInput): Promise<WorkspaceState> {
    await this.#beforeMutation()
    const state = changeWorkspaceMembers(await this.#local, input, Date.now())
    await this.#project(state)
    return state
  }

  async archiveWorkspace(input: WorkspaceLifecycleInput): Promise<WorkspaceState> {
    await this.#beforeMutation()
    const state = archiveWorkspace(await this.#local, input, Date.now())
    await this.#project(state)
    return state
  }

  async restoreWorkspace(input: WorkspaceLifecycleInput): Promise<WorkspaceState> {
    await this.#beforeMutation()
    const state = restoreWorkspace(await this.#local, input, Date.now())
    await this.#project(state)
    return state
  }
}
