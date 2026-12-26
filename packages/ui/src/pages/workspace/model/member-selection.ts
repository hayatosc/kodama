import type { AgentSummary, WorkspaceMemberView } from '@kodama/agents/protocol'

export function memberActive(
  agentId: string,
  agents: readonly AgentSummary[],
  members: readonly WorkspaceMemberView[],
): boolean {
  const member = members.find((candidate) => candidate.agentId === agentId)
  if (member === undefined) return false
  const status = agents.find((agent) => agent.agentId === agentId)?.status
  return status === 'active'
}

export function singleMemberReplacementNeeded(
  members: readonly WorkspaceMemberView[],
  agents: readonly AgentSummary[],
): boolean {
  if (members.length !== 1) return false
  const member = members[0]
  return member !== undefined && !memberActive(member.agentId, agents, members)
}

export type RoomRecipients =
  | { kind: 'send'; mentions: string[] }
  | { kind: 'picker' }
  | { kind: 'unavailable'; reason: 'mention' | 'reply' | 'none' }

export function resolveRoomRecipients(
  explicitMentions: readonly string[],
  replyAgentId: string | undefined,
  agents: readonly AgentSummary[],
  members: readonly WorkspaceMemberView[],
  choiceRequired = false,
): RoomRecipients {
  if (explicitMentions.length > 0) {
    if (explicitMentions.some((agentId) => !memberActive(agentId, agents, members))) {
      return { kind: 'unavailable', reason: 'mention' }
    }
    return { kind: 'send', mentions: [...explicitMentions] }
  }
  const eligible = members.filter((member) => memberActive(member.agentId, agents, members))
  if (choiceRequired && eligible.length > 0) return { kind: 'picker' }
  if (replyAgentId !== undefined) {
    if (!memberActive(replyAgentId, agents, members)) {
      return { kind: 'unavailable', reason: 'reply' }
    }
    return { kind: 'send', mentions: [replyAgentId] }
  }
  if (eligible.length > 1) return { kind: 'picker' }
  const sole = eligible[0]
  if (sole === undefined) return { kind: 'unavailable', reason: 'none' }
  return { kind: 'send', mentions: [sole.agentId] }
}

export interface PendingSend {
  requestId: string
  content: string
  /** Recipients the request was sent to. */
  mentions: string[]
  /** Recipient chosen in the composer; empty when it was inferred or picked in the prompt. */
  selection: string[]
  replyToMessageId?: string
}

/**
 * Whether an attempt repeats a send whose outcome is unknown. The same request must then go out
 * again, even if members changed since, or the message could be posted twice.
 */
export function repeatsPendingSend(
  pending: PendingSend,
  attempt: {
    content: string
    selection: readonly string[]
    picked: string | undefined
    replyToMessageId: string | undefined
  },
): boolean {
  if (
    pending.content !== attempt.content ||
    pending.replyToMessageId !== attempt.replyToMessageId
  ) {
    return false
  }
  const [sent, wanted] =
    attempt.picked === undefined
      ? [pending.selection, attempt.selection]
      : [pending.mentions, [attempt.picked]]
  return sent.length === wanted.length && sent.every((id, index) => id === wanted[index])
}
