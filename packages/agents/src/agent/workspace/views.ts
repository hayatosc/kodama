import { parseStoredAvatar } from '../../avatar.ts'
import type { AvatarChoice } from '../../avatar.ts'
import type { AgentStatus, WorkspaceParticipation } from '../../protocol.ts'
import type {
  WorkspaceMemberView,
  WorkspaceMessageActor,
  WorkspaceMessageView,
  WorkspaceSummary,
  WorkspaceTurnView,
  WorkspaceView,
} from '../../protocol.ts'
import type { WorkspaceMessageRecord, WorkspaceState, WorkspaceTurnRecord } from './types.ts'

export interface WorkspaceAgentView {
  displayName: string
  avatar: AvatarChoice | null
  status: AgentStatus
}

export type WorkspaceAgentMap = ReadonlyMap<string, WorkspaceAgentView>

export function workspaceMemberViews(
  memberIds: readonly string[],
  agents: WorkspaceAgentMap,
  participations: Readonly<Record<string, WorkspaceParticipation>> = {},
): WorkspaceMemberView[] {
  return memberIds.map((agentId) => {
    const participation = participations[agentId] ?? 'normal'
    const agent = agents.get(agentId)
    if (agent === undefined) {
      return { agentId, displayName: 'Deleted agent', status: 'deleted', participation }
    }
    return {
      agentId,
      displayName: agent.displayName,
      ...(agent.avatar === null ? {} : { avatar: agent.avatar }),
      status: agent.status,
      participation,
    }
  })
}

export function workspaceSummaryOf(
  state: WorkspaceState,
  agents: WorkspaceAgentMap,
): WorkspaceSummary {
  return {
    workspaceId: state.workspaceId,
    name: state.name,
    status: state.status,
    members: workspaceMemberViews(state.memberIds, agents, state.participations),
    revision: state.revision,
    lastMessageSeq: state.lastMessageSeq,
    unreadCount: Math.max(0, state.lastMessageSeq - state.readPosition),
    working: state.activeTurnCount > 0,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
  }
}

export function workspaceViewOf(state: WorkspaceState, agents: WorkspaceAgentMap): WorkspaceView {
  return {
    ...workspaceSummaryOf(state, agents),
    instructions: state.instructions,
  }
}

export function workspaceMessageActorOf(message: WorkspaceMessageRecord): WorkspaceMessageActor {
  if (message.actorKind === 'operator') return { kind: 'operator' }
  if (message.actorKind === 'system' || message.actorAgentId === null) return { kind: 'system' }
  const avatar = parseStoredAvatar(message.actorAvatarJson)
  return {
    kind: 'agent',
    agentId: message.actorAgentId,
    displayName: message.actorDisplayName ?? 'Deleted agent',
    ...(avatar === null ? {} : { avatar }),
  }
}

export function workspaceMessageViewOf(message: WorkspaceMessageRecord): WorkspaceMessageView {
  return {
    seq: message.seq,
    messageId: message.messageId,
    requestId: message.requestId,
    ...(message.workId === undefined ? {} : { workId: message.workId }),
    actor: workspaceMessageActorOf(message),
    content: message.content,
    ...(message.context === null ? {} : { context: message.context }),
    ...(message.files.length === 0 ? {} : { files: message.files }),
    mentions: message.mentions,
    ...(message.everyone ? { everyone: true } : {}),
    ...(message.replyToMessageId === null ? {} : { replyToMessageId: message.replyToMessageId }),
    ...(message.turnId === null ? {} : { turnId: message.turnId }),
    createdAt: message.createdAt,
  }
}

export function workspaceTurnViewOf(turn: WorkspaceTurnRecord): WorkspaceTurnView {
  return {
    turnId: turn.turnId,
    messageId: turn.messageId,
    agentId: turn.agentId,
    state: turn.state,
    attempt: turn.attempt,
    createdAt: turn.createdAt,
    ...(turn.startedAt === null ? {} : { startedAt: turn.startedAt }),
    ...(turn.settledAt === null ? {} : { settledAt: turn.settledAt }),
    ...(turn.error === null ? {} : { error: turn.error }),
    ...(turn.resultMessageId === null ? {} : { resultMessageId: turn.resultMessageId }),
    ...(turn.retryOfTurnId === null ? {} : { retryOfTurnId: turn.retryOfTurnId }),
    ...(turn.partialText.length === 0 ? {} : { partialText: turn.partialText }),
    ...(turn.optional ? { optional: true } : {}),
    ...(turn.declined ? { declined: true } : {}),
    slot: turn.slot,
    ...(turn.roundId.length === 0 ? {} : { roundId: turn.roundId }),
  }
}
