import * as v from 'valibot'
import { parseStoredSettings } from '../../registry/config.ts'
import { versionRow } from '../../registry/versions.ts'
import type { ManagementCall } from '../../registry/call.ts'
import type { ApplyResult, McpToolSelection } from '../../../protocol.ts'
import { listMcpServerCredentials } from '../authorization/vault-db.ts'
import type { mcpCatalogTools, mcpServer } from './catalog.ts'
import { isReadOnlyMcpTool } from './definitions.ts'

const syncToolIdsSchema = v.array(v.pipe(v.string(), v.uuid()))

/** Result counts distinguishing committed registry versions from live Durable Object adoption. */
export interface McpAgentSyncCounts {
  committedAgents: number
  appliedAgents: number
  pendingAgents: number
  failedAgents: number
  assignedAgents: number
}

/** Parse persisted server-level tool IDs, distinguishing absent (`null`) from empty (`[]`). */
export function parseSyncToolIds(json: string | null): string[] | undefined {
  if (json === null) return undefined
  try {
    const parsed = v.safeParse(syncToolIdsSchema, JSON.parse(json))
    return parsed.success ? parsed.output : undefined
  } catch {
    return undefined
  }
}

export type AgentMcpEntries = { selected: McpToolSelection[]; tools: string[]; disabled: boolean }

export function readAgentMcpEntries(settingsJson: string, serverId: string): AgentMcpEntries {
  const settings = parseStoredSettings(JSON.parse(settingsJson))
  return {
    selected: (settings.mcp ?? []).filter((entry) => entry.serverId === serverId),
    tools: settings.tools,
    disabled: settings.disabledMcpServerIds?.includes(serverId) ?? false,
  }
}

export function selectionPolicy(
  server: Awaited<ReturnType<typeof mcpServer>>,
  tools: Awaited<ReturnType<typeof mcpCatalogTools>>,
) {
  return new Map(
    tools.map((tool) => [
      tool.toolId,
      {
        digest: tool.digest,
        readOnly: isReadOnlyMcpTool(server.endpoint, server.syncReadOnly, tool.definitionJson),
      },
    ]),
  )
}

export function selectionMatches(
  current: AgentMcpEntries,
  expected: {
    serverRevision: number
    credentialId: string
    toolIds: readonly string[]
    policy: ReturnType<typeof selectionPolicy>
  },
): boolean {
  if (current.selected.length !== expected.toolIds.length) return false
  const wanted = new Set(expected.toolIds)
  const seen = new Set<string>()
  for (const entry of current.selected) {
    if (!wanted.has(entry.toolId) || seen.has(entry.toolId)) return false
    seen.add(entry.toolId)
    const tool = expected.policy.get(entry.toolId)
    if (
      !tool ||
      entry.serverRevision !== expected.serverRevision ||
      entry.credentialId !== expected.credentialId ||
      (entry.readOnly !== false) !== tool.readOnly ||
      entry.digest !== tool.digest ||
      current.tools.includes(entry.modelName) === current.disabled
    ) {
      return false
    }
  }
  return seen.size === wanted.size
}

export async function resolvePinnedCredentialId(
  call: ManagementCall,
  serverId: string,
  pinnedCredentialId: string | null | undefined,
): Promise<string | undefined> {
  const credentials = await listMcpServerCredentials(call.db, serverId)
  if (pinnedCredentialId) {
    const pinned = credentials.find((item) => item.credentialId === pinnedCredentialId)
    return pinned?.status === 'active' ? pinned.credentialId : undefined
  }
  const active = credentials.filter((item) => item.status === 'active')
  return active.length === 1 ? active[0]?.credentialId : undefined
}

export async function isTargetVersionApplied(
  call: ManagementCall,
  agentId: string,
  serverId: string,
  targetVersion: number,
  apply: ApplyResult | undefined,
  matchesExpected: (entries: AgentMcpEntries) => boolean,
): Promise<boolean> {
  if (!apply || apply.appliedVersion < targetVersion) return false
  if (apply.appliedVersion === targetVersion) return true
  try {
    const appliedRow = await versionRow(call.db, agentId, apply.appliedVersion)
    if (!appliedRow) return false
    return matchesExpected(readAgentMcpEntries(appliedRow.settingsJson, serverId))
  } catch {
    return false
  }
}

/**
 * Push a server's durable sync policy across every active working agent, reporting committed vs.
 * live-applied vs. failed agents without letting one agent's failure abort the rest.
 */
