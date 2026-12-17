import { createQueryRefresh } from '#shared/lib/query-refresh.js'
import {
  adminAgents,
  agentConfig,
  audit,
  consistency,
  credentials,
} from '../api/settings.remote.js'

export const registryReads = createQueryRefresh<void>(adminAgents)
export const configReads = createQueryRefresh(agentConfig)
export const credentialReads = createQueryRefresh<void>(credentials)
export const consistencyReads = createQueryRefresh<void>(consistency)
export const firstAuditReads = createQueryRefresh<void>(() => audit({}))

export async function readChangedAgent(agentId: string): Promise<void> {
  await Promise.all([registryReads.refresh(), configReads.refresh(agentId)])
}
