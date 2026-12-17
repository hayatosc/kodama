/** Settings queries shared across panels, refreshed only on the client. @module */
import { createQueryRefresh } from '#shared/lib/query-refresh.js'
import {
  adminAgents,
  agentConfig,
  audit,
  consistency,
  credentials,
  mcpCatalog,
  mcpServerDetail,
} from '../api/settings.remote.js'

/** The registry shared by the settings panels. */
export const registryReads = createQueryRefresh<void>(adminAgents)
/** One queue per agent, even when its editor has unmounted. */
export const configReads = createQueryRefresh(agentConfig)
/** Credential operations can overlap; only this queue refreshes their shared list. */
export const credentialReads = createQueryRefresh<void>(credentials)
/** Shared MCP server catalog and UI metadata status. */
export const mcpCatalogReads = createQueryRefresh<void>(mcpCatalog)
/** One refresh queue per MCP server detail view. */
export const mcpDetailReads = createQueryRefresh(mcpServerDetail)
/** Reopening the report and settling a check reread the same stored result. */
export const consistencyReads = createQueryRefresh<void>(consistency)
/** Cursor pages must wait for the last reread of the first page. */
export const firstAuditReads = createQueryRefresh<void>(() => audit({}))

/** Both reads use the same queues after a command as after navigation. */
export async function readChangedAgent(agentId: string): Promise<void> {
  await Promise.all([registryReads.refresh(), configReads.refresh(agentId)])
}
