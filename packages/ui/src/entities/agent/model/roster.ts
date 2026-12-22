import type { AgentSummary } from '@kodama/agents/protocol'

export function isListed(agent: Pick<AgentSummary, 'status'>): boolean {
  return agent.status !== 'deleting' && agent.status !== 'deleted'
}

export function mainAgentOf(agents: readonly AgentSummary[]): string | undefined {
  const working = agents.filter((agent) => agent.kind === 'working' && isListed(agent))
  return (working.find((agent) => agent.slug === 'assistant') ?? working[0])?.agentId
}
