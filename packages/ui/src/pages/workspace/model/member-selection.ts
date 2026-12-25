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
