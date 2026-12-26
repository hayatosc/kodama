import { DurableObject } from 'cloudflare:workers'
import type { AgentEnv } from '../../env.ts'
import { projectWorkspaceDirectory } from '../../control-plane/workspace.repository.ts'
import { admitAgent } from '../../control-plane/registry.service.ts'
import { listAgentStatuses } from '../../control-plane/consistency.repository.ts'
import { stableArgsJson } from '../../lib/stable-args-json.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { openLocalDb } from '../local-db/local.ts'
import type { LocalDb } from '../local-db/local.ts'
import {
  archiveWorkspace,
  assertActive,
  changeWorkspaceMembers,
  clearWorkspaceProjectionPending,
  initializeWorkspace,
  markWorkspaceRead,
  restoreWorkspace,
  retryWorkspaceTurn,
  retryableWorkspaceTurn,
  sendWorkspaceMessage,
  stopWorkspaceTurns,
  updateWorkspace,
  workspaceHistory as readWorkspaceHistory,
  workspaceMembersReplay,
  workspaceMessageById,
  workspaceProjectionPendingRevision,
  workspaceRetryReplay,
  workspaceSendReplay,
  workspaceSnapshot,
} from '../local-db/workspace.repository.ts'
import type {
  ChangeWorkspaceMembersInput,
  InitializeWorkspaceInput,
  MarkWorkspaceReadInput,
  RetryWorkspaceTurnInput,
  SendWorkspaceMessageInput,
  StopWorkspaceInput,
  UpdateWorkspaceInput,
  WorkspaceHistoryInput,
  WorkspaceHistoryState,
  WorkspaceLifecycleInput,
  WorkspaceSendState,
  WorkspaceState,
  WorkspaceStopState,
  WorkspaceTurnRecord,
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

  async workspaceSend(request: SendWorkspaceMessageInput): Promise<WorkspaceSendState> {
    const db = await this.#local
    const mentions = request.mentions ?? []
    const replyToMessageId = request.replyToMessageId ?? null
    const payloadHash = stableArgsJson({
      content: request.content,
      mentions,
      replyToMessageId,
    })
    const replayed = workspaceSendReplay(db, request.requestId, payloadHash)
    if (replayed !== undefined) return replayed
    const state = workspaceSnapshot(db)
    assertActive(state)
    let replyTargetAgentId: string | null = null
    if (replyToMessageId !== null) {
      const target = workspaceMessageById(db, replyToMessageId)
      if (target === undefined) {
        throw new TypeError(`Unknown workspace message: ${replyToMessageId}`)
      }
      if (target.actorKind === 'agent' && target.actorAgentId !== null) {
        replyTargetAgentId = target.actorAgentId
      }
    }
    let targetAgentIds: string[] = []
    let inferredFromMemberIds: string[] | undefined
    if (mentions.length > 0) targetAgentIds = [...mentions]
    else if (replyTargetAgentId !== null) targetAgentIds = [replyTargetAgentId]
    else {
      const active = new Set(
        (await listAgentStatuses(this.env.MANAGEMENT_DB, state.memberIds))
          .filter((row) => row.status === 'active')
          .map((row) => row.agentId),
      )
      const eligible = state.memberIds.filter((agentId) => active.has(agentId))
      if (eligible.length === 1) {
        const [sole] = eligible
        if (sole !== undefined) targetAgentIds = [sole]
        inferredFromMemberIds = state.memberIds
      }
    }
    for (const agentId of targetAgentIds) {
      if (!state.memberIds.includes(agentId)) {
        throw new TypeError(`workspace_member_unavailable: ${agentId} is not a member`)
      }
    }
    for (const agentId of targetAgentIds) {
      await admitAgent(this.env.MANAGEMENT_DB, agentId, 'chat')
    }
    const now = Date.now()
    return sendWorkspaceMessage(db, {
      requestId: request.requestId,
      messageId: uuidv7(now),
      payloadHash,
      content: request.content,
      mentions,
      replyToMessageId,
      targetAgentIds,
      ...(inferredFromMemberIds === undefined ? {} : { inferredFromMemberIds }),
      createdAt: now,
    })
  }

  async workspaceStop(input: StopWorkspaceInput): Promise<WorkspaceStopState> {
    return stopWorkspaceTurns(await this.#local, input, Date.now())
  }

  async workspaceRetry(input: RetryWorkspaceTurnInput): Promise<WorkspaceTurnRecord> {
    const db = await this.#local
    const replayed = workspaceRetryReplay(db, input)
    if (replayed !== undefined) return replayed
    const { turn } = retryableWorkspaceTurn(db, input.turnId)
    await admitAgent(this.env.MANAGEMENT_DB, turn.agentId, 'chat')
    return retryWorkspaceTurn(db, input, Date.now())
  }

  async workspaceHistory(input: WorkspaceHistoryInput): Promise<WorkspaceHistoryState> {
    return readWorkspaceHistory(await this.#local, input)
  }

  async workspaceMarkRead(input: MarkWorkspaceReadInput): Promise<number> {
    return markWorkspaceRead(await this.#local, input, Date.now())
  }
}
