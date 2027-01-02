import { auditByOpId } from '../../registry/audit.ts'
import { versionRow } from '../../registry/versions.ts'
import { pushDesired } from '../../registry/agents.ts'
import type { ManagementCall } from '../../registry/call.ts'
import { errorText } from '../../../shared/errors.ts'
import { findWorkingAgent } from './catalog-db.ts'
import { listMcpCatalog, mcpCatalogTools, mcpServer } from './catalog.ts'
import { assignMcp, creationAssignmentId, unassignMcp } from './servers.ts'
import type { McpSyncPolicyFence } from './servers.ts'
import {
  parseSyncToolIds,
  readAgentMcpEntries,
  resolvePinnedCredentialId,
  selectionMatches,
  selectionPolicy,
} from './sync-policy.ts'

export type ApprovedMcpServer = {
  serverId: string
  revision: number
  syncVersion: number
  catalogDigest: string | null
}

export async function syncSyncedMcpServersToAgent(
  call: ManagementCall,
  kek: string,
  agentId: string,
  approval?: { servers: readonly ApprovedMcpServer[]; attached: string[] },
): Promise<boolean> {
  const expected = new Map<string, Parameters<typeof selectionMatches>[1]>()
  let changed = false
  try {
    const servers = await listMcpCatalog(call.db)
    const eligible = servers.filter(
      (server) => server.enabled && server.syncEnabled && server.catalogDigest !== null,
    )
    if (eligible.length === 0) return false

    const initialAgent = await findWorkingAgent(call.db, agentId)
    if (!initialAgent || initialAgent.status !== 'active') return false

    for (const listed of eligible) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          // Re-read inside the loop so we never pass a stale catalogDigest or syncVersion snapshot.
          const current = await mcpServer(call.db, listed.serverId)
          if (!current.enabled || !current.syncEnabled || !current.catalogDigest) {
            break
          }
          if (
            approval &&
            !approval.servers.some(
              (server) =>
                server.serverId === current.serverId &&
                server.revision === current.revision &&
                server.syncVersion === current.syncVersion &&
                server.catalogDigest === current.catalogDigest,
            )
          )
            break
          const savedIds = parseSyncToolIds(current.syncToolIdsJson)
          if (savedIds === undefined) break

          const agent = await findWorkingAgent(call.db, agentId)
          if (!agent || agent.status !== 'active') return changed
          const previous = await versionRow(call.db, agentId, agent.currentVersion)
          if (!previous) break
          const currentEntries = readAgentMcpEntries(previous.settingsJson, current.serverId)

          const tools = await mcpCatalogTools(call.db, current.serverId)
          const validTools = tools.filter((tool) => tool.rejection === null && tool.present)
          const validToolIds = new Set(validTools.map((tool) => tool.toolId))
          const policy = selectionPolicy(current, validTools)
          const toolIds = [...new Set(savedIds.filter((id) => validToolIds.has(id)))]
          const readOnly = current.syncReadOnly
          const fence: McpSyncPolicyFence = {
            revision: current.revision,
            syncVersion: current.syncVersion,
            expectedCatalogVersion: current.catalogVersion,
            requireEnabled: true,
            requireSyncEnabled: true,
            preserveDenies: true,
          }

          if (toolIds.length === 0) {
            if (approval) break
            if (currentEntries.selected.length > 0) {
              await unassignMcp(call, agentId, current.serverId, fence)
              changed = true
            } else if (agent.appliedVersion < agent.currentVersion) {
              const apply = await pushDesired(call, agentId).catch(() => undefined)
              if (apply && apply.appliedVersion > agent.appliedVersion) changed = true
            }
            break
          }

          const credentialId = await resolvePinnedCredentialId(
            call,
            current.serverId,
            current.syncCredentialId,
          )
          if (!credentialId) break

          const selection = { serverRevision: current.revision, credentialId, toolIds, policy }
          if (approval) {
            expected.set(current.serverId, selection)
            // Only version one and versions atomically marked by this creation pass can be extended.
            if (
              agent.currentVersion !== 1 &&
              !(await auditByOpId(call.db, creationAssignmentId(agentId, agent.currentVersion)))
            )
              break
            fence.creationVersion = agent.currentVersion
          }
          if (selectionMatches(currentEntries, selection)) {
            if (agent.appliedVersion < agent.currentVersion) {
              const apply = await pushDesired(call, agentId).catch(() => undefined)
              if (apply && apply.appliedVersion > agent.appliedVersion) changed = true
            }
            break
          }

          await assignMcp(
            call,
            kek,
            {
              serverId: current.serverId,
              credentialId,
              agentId,
              toolIds,
              catalogDigest: current.catalogDigest,
              readOnly,
            },
            undefined,
            fence,
          )
          changed = true
          break
        } catch (error) {
          if (/mcp_commit_authorized/u.test(errorText(error)) && attempt === 0) continue
          // Keep agent creation and lifecycle transitions resilient if a credential needs reauth.
          break
        }
      }
    }
    if (approval && expected.size) {
      const final = await findWorkingAgent(call.db, agentId)
      const applied = final && (await versionRow(call.db, agentId, final.appliedVersion))
      if (applied)
        for (const [id, selection] of expected) {
          const entries = readAgentMcpEntries(applied.settingsJson, id)
          if (!entries.disabled && selectionMatches(entries, selection)) approval.attached.push(id)
        }
    }
  } catch {
    // Ignore global lookup failures during agent lifecycle transitions.
  }
  return changed
}
