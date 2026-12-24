import type { AgentSummary } from '@kodama/agents/protocol'

export function isListed(agent: Pick<AgentSummary, 'status'>): boolean {
  return agent.status !== 'deleting' && agent.status !== 'deleted'
}

export function mainAgentOf(agents: readonly AgentSummary[]): string | undefined {
  return agents.find((agent) => agent.kind === 'working' && isListed(agent) && agent.main === true)
    ?.agentId
}
