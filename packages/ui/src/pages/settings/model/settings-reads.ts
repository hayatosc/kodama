import {
  agentDetailReads,
  agentRegistryReads,
  refreshAgentReads,
} from '#features/manage-agent/model/reads.js'
import { createQueryRefresh } from '#shared/api/query-refresh.js'
import { consistency, credentials, mcpCatalog, mcpServerDetail } from '../api/settings.remote.js'

export const registryReads = agentRegistryReads
export const configReads = agentDetailReads
export const credentialReads = createQueryRefresh<void>(credentials)
export const mcpCatalogReads = createQueryRefresh<void>(mcpCatalog)
export const mcpDetailReads = createQueryRefresh(mcpServerDetail)
export const consistencyReads = createQueryRefresh<void>(consistency)

export async function readChangedAgent(agentId: string): Promise<void> {
  await refreshAgentReads(agentId)
}
