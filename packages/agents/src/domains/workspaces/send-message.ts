import type { WorkspaceStreamEvent } from '../../protocol.ts'
import type { AgentEnv } from '../../env.ts'
import { stableArgsJson } from '../../shared/stable-args-json.ts'
import { uuidv7 } from '../../shared/uuid.ts'
import { admitAgent } from '../registry/registry.ts'
import { listAgentStatuses } from '../registry/consistency.ts'
import type { LocalDb } from '../object-storage/db.ts'
import { isShortAffirmation, isTrivialAcknowledgement } from './acknowledgement.ts'
import {
  assertActive,
  sendWorkspaceMessage,
  workspaceHistory as readWorkspaceHistory,
  workspaceMessageById,
  workspaceSendReplay,
  workspaceSnapshot,
} from './storage/workspace.ts'
import { workspaceMessageViewOf } from './views.ts'
import type {
  SendWorkspaceMessageInput,
  WorkspaceSendState,
  WorkspaceState,
  WorkspaceTurnRecord,
} from './types.ts'

const GREETING =
  /^(?:こんにちは|こんばんは|おはよう|おはようございます|hello|hi|hey|よろしく|よろしくお願いします)(?:\s+(?:all|everyone|team))?[!！。.\s]*$/iu
const TRAILING_QUESTION = /[?？](?:["'”」』）)*_\s]*)$/u

function affirmedAgentId(db: LocalDb, content: string): string | undefined {
  if (!isShortAffirmation(content)) return undefined
  const latest = readWorkspaceHistory(db, { limit: 1 }).messages[0]
  if (latest?.actorKind !== 'agent' || !TRAILING_QUESTION.test(latest.content)) return undefined
  return latest.actorAgentId ?? undefined
}

interface WorkspaceMessageSendDeps {
  ctx: DurableObjectState
  env: AgentEnv
  local: Promise<LocalDb>
  beforeMutation: () => Promise<void>
  publish: (event: WorkspaceStreamEvent) => void
  publishTurn: (workspaceId: string, turn: WorkspaceTurnRecord) => void
  publishRoute: (workspaceId: string, messageId: string, active: boolean) => void
  abortMemberReply: (agentId: string, turnId: string) => Promise<void>
  project: (state: WorkspaceState) => Promise<void>
  runRoute: (messageId: string) => Promise<void>
  scheduleExtraction: (workspaceId: string) => Promise<void>
}

export class WorkspaceMessageSend {
  readonly #deps: WorkspaceMessageSendDeps

  constructor(deps: WorkspaceMessageSendDeps) {
    this.#deps = deps
  }

  async send(request: SendWorkspaceMessageInput): Promise<WorkspaceSendState> {
    await this.#deps.beforeMutation()
    const db = await this.#deps.local
    const mentions = request.mentions ?? []
    const everyone = request.everyone === true
    const replyToMessageId = request.replyToMessageId ?? null
    const payload = {
      content: request.content,
      ...(request.context === undefined ? {} : { context: request.context }),
      mentions,
      ...(everyone ? { everyone: true } : {}),
      replyToMessageId,
    }
    const payloadHash = stableArgsJson(payload)
    const previousHash =
      request.previousContext === undefined
        ? undefined
        : stableArgsJson({ ...payload, context: request.previousContext })
    const replayed = workspaceSendReplay(db, request.requestId, payloadHash, previousHash)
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
    const uniqueMentions = [...new Set(mentions)]
    const active = new Set(
      (await listAgentStatuses(this.#deps.env.MANAGEMENT_DB, state.memberIds))
        .filter((row) => row.status === 'active')
        .map((row) => row.agentId),
    )
    let targetAgentIds: string[] = []
    let routingCandidates: string[] | undefined
    let silence = false
    let inferredFromMemberIds: string[] | undefined
    if (uniqueMentions.length > 0) {
      for (const agentId of uniqueMentions) {
        if (!state.memberIds.includes(agentId)) {
          throw new TypeError(`workspace_member_unavailable: ${agentId} is not a member`)
        }
      }
      targetAgentIds = uniqueMentions.filter((agentId) => active.has(agentId))
      if (targetAgentIds.length === 0) {
        const [firstMention] = uniqueMentions
        if (firstMention !== undefined) {
          await admitAgent(this.#deps.env.MANAGEMENT_DB, firstMention, 'chat')
          targetAgentIds = [firstMention]
        }
      }
    } else if (everyone) {
      targetAgentIds = state.memberIds.filter((agentId) => active.has(agentId))
      if (targetAgentIds.length === 0) {
        throw new TypeError('workspace_no_available_members: no active workspace members')
      }
    } else if (replyTargetAgentId !== null) {
      if (!state.memberIds.includes(replyTargetAgentId)) {
        throw new TypeError(`workspace_member_unavailable: ${replyTargetAgentId} is not a member`)
      }
      if (!active.has(replyTargetAgentId)) {
        await admitAgent(this.#deps.env.MANAGEMENT_DB, replyTargetAgentId, 'chat')
      }
      targetAgentIds = [replyTargetAgentId]
    } else {
      const activeMembers = state.memberIds.filter((agentId) => active.has(agentId))
      if (activeMembers.length === 0) {
        throw new TypeError('workspace_no_available_members: no active workspace members')
      }
      const eligible = activeMembers.filter(
        (agentId) => state.participations[agentId] !== 'mentioned',
      )
      if (isTrivialAcknowledgement(request.content)) {
        const affirmed =
          replyToMessageId === null ? affirmedAgentId(db, request.content) : undefined
        const [sole] = eligible
        if (affirmed !== undefined && eligible.includes(affirmed)) {
          targetAgentIds = [affirmed]
        } else if (
          activeMembers.length === 1 &&
          sole !== undefined &&
          GREETING.test(request.content.trim())
        ) {
          targetAgentIds = [sole]
          inferredFromMemberIds = state.memberIds
        } else {
          silence = true
        }
      } else if (eligible.length === 1) {
        const [sole] = eligible
        if (sole !== undefined) targetAgentIds = [sole]
        inferredFromMemberIds = state.memberIds
      } else if (eligible.length > 1) {
        routingCandidates = eligible
      } else {
        throw new TypeError('workspace_member_selection_required: no eligible recipients')
      }
    }
    const now = Date.now()
    const result = sendWorkspaceMessage(db, {
      requestId: request.requestId,
      messageId: uuidv7(now),
      payloadHash,
      content: request.content,
      ...(request.context === undefined ? {} : { context: request.context }),
      mentions: everyone ? [] : uniqueMentions,
      everyone,
      replyToMessageId,
      targetAgentIds,
      ...(routingCandidates === undefined
        ? {}
        : {
            routingCandidates,
            routingGenerations: Object.fromEntries(
              routingCandidates.map((agentId) => [agentId, state.memberGenerations[agentId] ?? 1]),
            ),
          }),
      ...(silence ? { silence: true } : {}),
      ...(inferredFromMemberIds === undefined ? {} : { inferredFromMemberIds }),
      createdAt: now,
    })
    if (!result.created) return result
    for (const turn of result.cancelledTurns ?? []) {
      this.#deps.publishTurn(state.workspaceId, turn)
      await this.#deps.abortMemberReply(turn.agentId, turn.turnId)
    }
    this.#deps.publish({
      type: 'message',
      workspaceId: state.workspaceId,
      message: workspaceMessageViewOf(result.message),
    })
    for (const turn of result.turns) this.#deps.publishTurn(state.workspaceId, turn)
    if (result.routing) this.#deps.publishRoute(state.workspaceId, result.message.messageId, true)
    await this.#deps.project(workspaceSnapshot(db))
    if (routingCandidates !== undefined)
      this.#deps.ctx.waitUntil(this.#deps.runRoute(result.message.messageId))
    if (result.turns.length > 0 || routingCandidates !== undefined) {
      await this.#deps.ctx.storage.setAlarm(Date.now())
    }
    await this.#deps.scheduleExtraction(state.workspaceId)
    return result
  }
}
