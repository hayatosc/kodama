import type { AgentSummary, WorkspaceMemberView } from '@kodama/agents/protocol'

export function memberActive(
  agentId: string,
  agents: readonly AgentSummary[],
  members: readonly WorkspaceMemberView[],
): boolean {
  const member = members.find((candidate) => candidate.agentId === agentId)
  if (member === undefined) return false
  const agent = agents.find((candidate) => candidate.agentId === agentId)
  return agent === undefined ? member.status === 'active' : agent.status === 'active'
}

export function singleMemberReplacementNeeded(
  members: readonly WorkspaceMemberView[],
  agents: readonly AgentSummary[],
): boolean {
  if (members.length !== 1) return false
  const member = members[0]
  return member !== undefined && !memberActive(member.agentId, agents, members)
}

export type RecipientProblem = 'picker' | 'mention' | 'reply' | 'none'

/** Why a send cannot go out yet; without a recipient, the service selects who answers. */
export function recipientProblem(
  explicitMentions: readonly string[],
  replyAgentId: string | undefined,
  agents: readonly AgentSummary[],
  members: readonly WorkspaceMemberView[],
  choiceRequired = false,
): RecipientProblem | undefined {
  if (!members.some((member) => memberActive(member.agentId, agents, members))) return 'none'
  if (explicitMentions.length > 0) {
    return explicitMentions.every((agentId) => memberActive(agentId, agents, members))
      ? undefined
      : 'mention'
  }
  if (choiceRequired) return 'picker'
  return replyAgentId === undefined || memberActive(replyAgentId, agents, members)
    ? undefined
    : 'reply'
}

export interface PendingSend {
  requestId: string
  content: string
  /** Recipients the request was sent to; empty when the service selects them. */
  mentions: string[]
  everyone: boolean
  /** Recipients chosen in the composer; empty when none were or one was picked in the prompt. */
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
    everyone: boolean
    selection: readonly string[]
    picked: string | undefined
    replyToMessageId: string | undefined
  },
): boolean {
  if (
    pending.content !== attempt.content ||
    pending.everyone !== attempt.everyone ||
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
