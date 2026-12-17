/**
 * Durable server-level MCP tool synchronization across active working agents.
 * Automatic fan-out and lifecycle sync apply only to servers explicitly opted into sync policy;
 * chat-registered or CLI-managed servers keep explicit per-agent assignments untouched.
 *
 * @module
 */
import * as v from 'valibot'
import { auditStatement } from '../../control-plane/audit.service.ts'
import { parseStoredSettings } from '../../control-plane/config.ts'
import { listRegistryAgents } from '../../control-plane/registry.repository.ts'
import { versionRow } from '../../control-plane/versions.service.ts'
import { pushDesired } from '../../control-plane/workflows/agents.service.ts'
import type { ManagementCall } from '../../control-plane/workflows/agents.service.ts'
import { runBatch } from '../../lib/reylo.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import type { McpToolSelection } from '../../protocol.ts'
import { listMcpServerCredentials } from '../authorization/vault.repository.ts'
import {
  findWorkingAgent,
  requireMcpTransition,
  updateMcpServerSyncPolicyStatement,
} from './catalog.repository.ts'
import { listMcpCatalog, mcpCatalogTools, mcpServer } from './catalog.service.ts'
import { assignMcp, discoverMcp, unassignMcp } from './servers.service.ts'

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

function readAgentMcpEntries(
  settingsJson: string,
  serverId: string,
): { selected: McpToolSelection[]; tools: string[] } {
  const settings = parseStoredSettings(JSON.parse(settingsJson))
  return {
    selected: (settings.mcp ?? []).filter((entry) => entry.serverId === serverId),
    tools: settings.tools,
  }
}

function selectionMatches(
  current: { selected: McpToolSelection[]; tools: string[] },
  expected: {
    serverRevision: number
    credentialId: string
    toolIds: readonly string[]
    readOnly: boolean
    toolDigests: ReadonlyMap<string, string>
  },
): boolean {
  if (current.selected.length !== expected.toolIds.length) return false
  const wanted = new Set(expected.toolIds)
  const seen = new Set<string>()
  for (const entry of current.selected) {
    if (!wanted.has(entry.toolId) || seen.has(entry.toolId)) return false
    seen.add(entry.toolId)
    if (
      entry.serverRevision !== expected.serverRevision ||
      entry.credentialId !== expected.credentialId ||
      (entry.readOnly !== false) !== expected.readOnly ||
      entry.digest !== expected.toolDigests.get(entry.toolId) ||
      !current.tools.includes(entry.modelName)
    ) {
      return false
    }
  }
  return seen.size === wanted.size
}

async function resolveActiveCredentialId(
  call: ManagementCall,
  serverId: string,
  preferredCredentialId?: string,
): Promise<string | undefined> {
  const credentials = await listMcpServerCredentials(call.db, serverId)
  if (preferredCredentialId) {
    const preferred = credentials.find((item) => item.credentialId === preferredCredentialId)
    return preferred?.status === 'active' ? preferred.credentialId : undefined
  }
  return credentials.find((item) => item.status === 'active')?.credentialId
}

/**
 * Push a server's durable sync policy across every active working agent, reporting committed vs.
 * live-applied vs. failed agents without letting one agent's failure abort the rest.
 */
export async function applyServerSyncPolicyToActiveAgents(
  call: ManagementCall,
  kek: string,
  serverId: string,
  preferredCredentialId?: string,
): Promise<McpAgentSyncCounts> {
  const server = await mcpServer(call.db, serverId)
  const tools = await mcpCatalogTools(call.db, serverId)
  if (!server.enabled || !server.syncEnabled || !server.catalogDigest) {
    return {
      committedAgents: 0,
      appliedAgents: 0,
      pendingAgents: 0,
      failedAgents: 0,
      assignedAgents: 0,
    }
  }

  const validTools = tools.filter((tool) => tool.rejection === null && tool.present)
  const validToolIds = new Set(validTools.map((tool) => tool.toolId))
  const toolDigests = new Map(validTools.map((tool) => [tool.toolId, tool.digest]))
  const savedIds = parseSyncToolIds(server.syncToolIdsJson) ?? []
  const enabledToolIds = [...new Set(savedIds.filter((id) => validToolIds.has(id)))]
  const readOnly = server.syncReadOnly

  const activeCredentialId =
    enabledToolIds.length > 0
      ? await resolveActiveCredentialId(call, serverId, preferredCredentialId)
      : undefined
  if (enabledToolIds.length > 0 && !activeCredentialId) {
    return {
      committedAgents: 0,
      appliedAgents: 0,
      pendingAgents: 0,
      failedAgents: 0,
      assignedAgents: 0,
    }
  }

  const activeAgents = await listRegistryAgents(call.db, { kind: 'working', status: 'active' })
  let committedAgents = 0
  let appliedAgents = 0
  let pendingAgents = 0
  let failedAgents = 0

  for (const agent of activeAgents) {
    let current: { selected: McpToolSelection[]; tools: string[] }
    try {
      const previous = await versionRow(call.db, agent.agentId, agent.currentVersion)
      if (!previous) {
        failedAgents += 1
        continue
      }
      current = readAgentMcpEntries(previous.settingsJson, serverId)
    } catch {
      failedAgents += 1
      continue
    }

    if (enabledToolIds.length === 0) {
      if (current.selected.length === 0) {
        committedAgents += 1
        if (agent.appliedVersion >= agent.currentVersion) {
          appliedAgents += 1
        } else {
          const apply = await pushDesired(call, agent.agentId).catch(() => undefined)
          if (apply?.state === 'applied') appliedAgents += 1
          else pendingAgents += 1
        }
        continue
      }
      try {
        const res = await unassignMcp(call, agent.agentId, serverId)
        committedAgents += 1
        if (res.apply?.state === 'applied') appliedAgents += 1
        else pendingAgents += 1
      } catch {
        failedAgents += 1
      }
      continue
    }

    if (!activeCredentialId) {
      failedAgents += 1
      continue
    }

    if (
      selectionMatches(current, {
        serverRevision: server.revision,
        credentialId: activeCredentialId,
        toolIds: enabledToolIds,
        readOnly,
        toolDigests,
      })
    ) {
      committedAgents += 1
      if (agent.appliedVersion >= agent.currentVersion) {
        appliedAgents += 1
      } else {
        const apply = await pushDesired(call, agent.agentId).catch(() => undefined)
        if (apply?.state === 'applied') appliedAgents += 1
        else pendingAgents += 1
      }
      continue
    }

    try {
      const res = await assignMcp(call, kek, {
        serverId,
        credentialId: activeCredentialId,
        agentId: agent.agentId,
        toolIds: enabledToolIds,
        catalogDigest: server.catalogDigest,
        readOnly,
      })
      committedAgents += 1
      if (res.apply?.state === 'applied') appliedAgents += 1
      else pendingAgents += 1
    } catch {
      failedAgents += 1
    }
  }

  return {
    committedAgents,
    appliedAgents,
    pendingAgents,
    failedAgents,
    assignedAgents: enabledToolIds.length > 0 ? committedAgents : 0,
  }
}

async function readInitialAgentSelectionFallback(
  call: ManagementCall,
  serverId: string,
): Promise<{ toolIds: string[]; readOnly: boolean } | undefined> {
  const activeAgents = await listRegistryAgents(call.db, { kind: 'working', status: 'active' })
  for (const agent of activeAgents) {
    try {
      const row = await versionRow(call.db, agent.agentId, agent.currentVersion)
      if (!row) continue
      const { selected } = readAgentMcpEntries(row.settingsJson, serverId)
      if (selected.length === 0) continue
      return {
        toolIds: selected.map((item) => item.toolId),
        readOnly: selected.every((item) => item.readOnly !== false),
      }
    } catch {
      // Unreadable configs do not contribute a fallback selection.
    }
  }
  return undefined
}

/**
 * Refresh discovery (never undoing an explicit operator disable) and optionally persist & fan out
 * durable server-level tool selection policy across active working agents.
 */
export async function syncMcpServer(
  call: ManagementCall,
  kek: string,
  input: {
    serverId: string
    credentialId?: string
    discover?: boolean
    toolIds?: string[]
    readOnly?: boolean
    optIn?: boolean
  },
) {
  if (input.discover !== false) {
    const discoveryCredId = await resolveActiveCredentialId(
      call,
      input.serverId,
      input.credentialId,
    )
    await discoverMcp(call, kek, input.serverId, discoveryCredId)
  }

  const server = await mcpServer(call.db, input.serverId)
  const tools = await mcpCatalogTools(call.db, input.serverId)
  const validToolIds = new Set(
    tools.filter((tool) => tool.rejection === null && tool.present).map((t) => t.toolId),
  )

  const shouldPersistPolicy =
    server.syncEnabled ||
    input.optIn === true ||
    input.toolIds !== undefined ||
    input.readOnly !== undefined

  if (!shouldPersistPolicy || !server.catalogDigest) {
    const existingIds = parseSyncToolIds(server.syncToolIdsJson) ?? []
    return {
      server,
      tools,
      enabledToolIds: server.syncEnabled
        ? [...new Set(existingIds.filter((id) => validToolIds.has(id)))]
        : [],
      readOnly: server.syncReadOnly,
      committedAgents: 0,
      appliedAgents: 0,
      pendingAgents: 0,
      failedAgents: 0,
      assignedAgents: 0,
    }
  }

  const existingSavedIds = server.syncEnabled ? parseSyncToolIds(server.syncToolIdsJson) : undefined
  const fallback =
    existingSavedIds === undefined && input.toolIds === undefined
      ? await readInitialAgentSelectionFallback(call, server.serverId)
      : undefined
  const desiredRawIds = existingSavedIds ?? input.toolIds ?? fallback?.toolIds ?? [...validToolIds]
  const resolvedIds = input.toolIds ?? desiredRawIds
  const enabledToolIds = [...new Set(resolvedIds.filter((id) => validToolIds.has(id)))]
  const readOnly =
    input.readOnly ?? (server.syncEnabled ? server.syncReadOnly : (fallback?.readOnly ?? true))

  await runBatch(call.db, [
    ...requireMcpTransition(
      call.db,
      updateMcpServerSyncPolicyStatement(call.db, {
        syncToolIdsJson: JSON.stringify(enabledToolIds),
        syncReadOnly: readOnly,
        updatedAt: call.now,
        serverId: server.serverId,
        revision: server.revision,
      }),
      uuidv7(),
      Date.now(),
    ),
    auditStatement(call.db, {
      opId: uuidv7(),
      at: call.now,
      source: call.source,
      action: 'mcp.sync_policy',
      targetKind: 'system',
      targetId: server.serverId,
      detail: {
        revision: server.revision,
        toolIds: enabledToolIds,
        readOnly,
        enabled: server.enabled,
      },
    }),
  ])

  const counts = await applyServerSyncPolicyToActiveAgents(
    call,
    kek,
    server.serverId,
    input.credentialId,
  )
  const updatedServer = await mcpServer(call.db, server.serverId)
  return {
    server: updatedServer,
    tools,
    enabledToolIds,
    readOnly,
    ...counts,
  }
}

/**
 * Best-effort sync of all enabled, opted-in MCP servers onto a single active working agent during
 * creation, resume, restore, or delayed provisioning activation. Never throws.
 */
export async function syncSyncedMcpServersToAgent(
  call: ManagementCall,
  kek: string,
  agentId: string,
): Promise<boolean> {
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
      try {
        // Re-read inside the loop so we never pass a stale catalogDigest snapshot.
        const current = await mcpServer(call.db, listed.serverId)
        if (!current.enabled || !current.syncEnabled || !current.catalogDigest) {
          continue
        }
        const savedIds = parseSyncToolIds(current.syncToolIdsJson)
        if (savedIds === undefined) continue

        const agent = await findWorkingAgent(call.db, agentId)
        if (!agent || agent.status !== 'active') break
        const previous = await versionRow(call.db, agentId, agent.currentVersion)
        if (!previous) continue
        const currentEntries = readAgentMcpEntries(previous.settingsJson, current.serverId)

        const tools = await mcpCatalogTools(call.db, current.serverId)
        const validTools = tools.filter((tool) => tool.rejection === null && tool.present)
        const validToolIds = new Set(validTools.map((tool) => tool.toolId))
        const toolDigests = new Map(validTools.map((tool) => [tool.toolId, tool.digest]))
        const toolIds = [...new Set(savedIds.filter((id) => validToolIds.has(id)))]
        const readOnly = current.syncReadOnly

        if (toolIds.length === 0) {
          if (currentEntries.selected.length > 0) {
            await unassignMcp(call, agentId, current.serverId)
            changed = true
          }
          continue
        }

        const credentialId = await resolveActiveCredentialId(call, current.serverId)
        if (!credentialId) continue

        if (
          selectionMatches(currentEntries, {
            serverRevision: current.revision,
            credentialId,
            toolIds,
            readOnly,
            toolDigests,
          })
        ) {
          if (agent.appliedVersion < agent.currentVersion) {
            await pushDesired(call, agentId).catch(() => undefined)
          }
          continue
        }

        await assignMcp(call, kek, {
          serverId: current.serverId,
          credentialId,
          agentId,
          toolIds,
          catalogDigest: current.catalogDigest,
          readOnly,
        })
        changed = true
      } catch {
        // Keep agent creation and lifecycle transitions resilient if a credential needs reauth.
      }
    }
  } catch {
    // Ignore global lookup failures during agent lifecycle transitions.
  }
  return changed
}
