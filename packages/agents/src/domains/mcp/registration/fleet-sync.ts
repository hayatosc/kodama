import { listRegistryAgents } from '../../registry/registry-db.ts'
import { findSettingJson, upsertSetting } from '../../registry/settings.ts'
import type { ManagementCall } from '../../registry/call.ts'
import { listMcpCatalog } from './catalog.ts'
import { syncSyncedMcpServersToAgent } from './agent-sync.ts'

const MCP_FLEET_SYNC_BATCH = 50
const MCP_SYNC_CURSOR_KEY = 'mcp_sync_cursor'

export async function readMcpSyncCursor(call: ManagementCall): Promise<string> {
  const raw = await findSettingJson(call.db, MCP_SYNC_CURSOR_KEY)
  if (raw === undefined) return ''
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'string' ? parsed : ''
  } catch {
    return ''
  }
}

export async function writeMcpSyncCursor(call: ManagementCall, agentId: string): Promise<void> {
  await upsertSetting(call.db, MCP_SYNC_CURSOR_KEY, JSON.stringify(agentId))
}

/**
 * Bounded cursor sweep across already-active working agents so transient catalog or lookup
 * errors during activation cannot permanently leave an agent behind server sync policies.
 */

export async function reconcileSyncedMcpFleet(
  call: ManagementCall,
  kek: string,
): Promise<{ scanned: number; synced: number }> {
  const servers = await listMcpCatalog(call.db)
  const hasEligible = servers.some(
    (server) => server.enabled && server.syncEnabled && server.catalogDigest !== null,
  )
  if (!hasEligible) return { scanned: 0, synced: 0 }

  const activeAgents = await listRegistryAgents(call.db, { kind: 'working', status: 'active' })
  if (activeAgents.length === 0) return { scanned: 0, synced: 0 }

  const sorted = activeAgents
    .slice()
    .sort((a, b) => (a.agentId < b.agentId ? -1 : a.agentId > b.agentId ? 1 : 0))
  const cursor = await readMcpSyncCursor(call)
  const after = cursor === '' ? sorted : sorted.filter((agent) => agent.agentId > cursor)
  const batch =
    after.length >= MCP_FLEET_SYNC_BATCH || cursor === ''
      ? after.slice(0, MCP_FLEET_SYNC_BATCH)
      : [
          ...after,
          ...sorted
            .filter((agent) => agent.agentId <= cursor)
            .slice(0, MCP_FLEET_SYNC_BATCH - after.length),
        ]

  let synced = 0
  for (const agent of batch) {
    if (await syncSyncedMcpServersToAgent(call, kek, agent.agentId)) {
      synced += 1
    }
  }
  const last = batch.at(-1)
  if (last !== undefined) {
    await writeMcpSyncCursor(call, last.agentId)
  }
  return { scanned: batch.length, synced }
}
