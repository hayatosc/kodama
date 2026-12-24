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
): RoomRecipients {
  if (explicitMentions.length > 0) {
    if (explicitMentions.some((agentId) => !memberActive(agentId, agents, members))) {
      return { kind: 'unavailable', reason: 'mention' }
    }
    return { kind: 'send', mentions: [...explicitMentions] }
  }
  if (replyAgentId !== undefined) {
    if (!memberActive(replyAgentId, agents, members)) {
      return { kind: 'unavailable', reason: 'reply' }
    }
    return { kind: 'send', mentions: [replyAgentId] }
  }
  const eligible = members.filter((member) => memberActive(member.agentId, agents, members))
  if (eligible.length > 1) return { kind: 'picker' }
  const sole = eligible[0]
  if (sole === undefined) return { kind: 'unavailable', reason: 'none' }
  return { kind: 'send', mentions: [sole.agentId] }
}
