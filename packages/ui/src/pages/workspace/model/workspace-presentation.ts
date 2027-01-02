import { agentIdentity } from '#entities/agent/index.js'
import type {
  AgentSummary,
  WorkspaceMemberView,
  WorkspaceMessageView,
  WorkspaceTurnView,
} from '@kodama/agents/protocol'

interface WorkspacePresentationDeps {
  agents: () => readonly AgentSummary[]
  mainAgentId: () => string | undefined
  memberMap: () => ReadonlyMap<string, WorkspaceMemberView>
  messages: () => readonly WorkspaceMessageView[]
  turns: () => readonly WorkspaceTurnView[]
  archived: () => boolean
  activeMembers: () => readonly WorkspaceMemberView[]
}

const graphemeSegmenter =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : undefined

export function createWorkspacePresentation(deps: WorkspacePresentationDeps) {
  function memberLook(member: Pick<WorkspaceMemberView, 'agentId' | 'avatar'>) {
    return agentIdentity(
      member.agentId,
      { kind: 'working', main: member.agentId === deps.mainAgentId() },
      member.avatar,
    )
  }

  function agentLook(agentId: string) {
    const member = deps.memberMap().get(agentId)
    if (member !== undefined) return { member, look: memberLook(member) }
    const summary = deps.agents().find((agent) => agent.agentId === agentId)
    if (summary !== undefined) {
      return {
        member: {
          agentId,
          displayName: summary.displayName,
          status: summary.status,
          avatar: summary.avatar,
        },
        look: agentIdentity(
          agentId,
          { kind: summary.kind, main: agentId === deps.mainAgentId() },
          summary.avatar,
        ),
      }
    }
    return {
      member: { agentId, displayName: '削除されたエージェント', status: 'deleted' as const },
      look: agentIdentity(agentId, { kind: 'working' }),
    }
  }

  function messageById(messageId: string | undefined) {
    if (messageId === undefined) return undefined
    return deps.messages().find((message) => message.messageId === messageId)
  }

  function authorName(messageId: string | undefined): string {
    const target = messageById(messageId)
    if (target === undefined) return ''
    if (target.actor.kind === 'operator') return 'あなた'
    if (target.actor.kind === 'agent') return target.actor.displayName
    return 'システム'
  }

  function snippet(text: string): string {
    const segments = graphemeSegmenter?.segment(text) ?? text
    let preview = ''
    let count = 0
    for (const part of segments) {
      if (count === 48) return `${preview}…`
      preview += typeof part === 'string' ? part : part.segment
      count += 1
    }
    return text
  }

  function mentionNames(agentIds: readonly string[]): string {
    return agentIds.map((agentId) => `@${agentLook(agentId).member.displayName}`).join(' ')
  }

  function messageTurns(messageId: string) {
    return deps.turns().filter((turn) => turn.messageId === messageId)
  }

  function isLatestAttempt(turn: { messageId: string; agentId: string; attempt: number }): boolean {
    return !deps
      .turns()
      .some(
        (other) =>
          other.messageId === turn.messageId &&
          other.agentId === turn.agentId &&
          other.attempt > turn.attempt,
      )
  }

  function retryable(turn: { state: string; messageId: string; agentId: string; attempt: number }) {
    return (
      (turn.state === 'failed' || turn.state === 'cancelled') &&
      isLatestAttempt(turn) &&
      !deps.archived() &&
      deps.activeMembers().some((member) => member.agentId === turn.agentId) &&
      !deps
        .messages()
        .some(
          (message) =>
            message.actor.kind === 'agent' &&
            message.actor.agentId === turn.agentId &&
            message.replyToMessageId === turn.messageId,
        )
    )
  }

  return {
    memberLook,
    agentLook,
    messageById,
    authorName,
    snippet,
    mentionNames,
    messageTurns,
    isLatestAttempt,
    retryable,
  }
}
