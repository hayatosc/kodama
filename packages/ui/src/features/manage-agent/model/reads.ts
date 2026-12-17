import { createQueryRefresh } from '#shared/api/query-refresh.js'
import { adminAgents, agentConfig } from '../api/agent-management.remote.js'

export const agentRegistryReads = createQueryRefresh<void>(adminAgents)
export const agentDetailReads = createQueryRefresh(agentConfig)

export async function refreshAgentReads(agentId: string): Promise<void> {
  await Promise.all([agentRegistryReads.refresh(), agentDetailReads.refresh(agentId)])
}
