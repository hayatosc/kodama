import type { AgentSummary } from '@kodama/agents/protocol'

export function isListed(agent: Pick<AgentSummary, 'status'>): boolean {
  return agent.status !== 'deleting' && agent.status !== 'deleted'
}

export function mainAgentOf(
  agents: readonly AgentSummary[],
  mainAgentId?: string,
): string | undefined {
  const working = agents.filter((agent) => agent.kind === 'working' && isListed(agent))
  const preferred = working.find((agent) => agent.agentId === mainAgentId)
  const byAge = working.toSorted((a, b) => a.createdAt - b.createdAt)
  return (preferred ?? byAge.find((agent) => agent.status === 'active') ?? byAge[0])?.agentId
}
