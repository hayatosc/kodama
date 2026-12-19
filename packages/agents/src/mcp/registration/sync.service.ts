/**
 * Durable server-level MCP tool synchronization across active working agents.
 * Automatic fan-out and lifecycle sync apply only to servers explicitly opted into sync policy;
 * chat-registered or CLI-managed servers keep explicit per-agent assignments untouched.
 *
 * @module
 */
import * as v from 'valibot'
import { auditByOpId, auditStatement } from '../../control-plane/audit.service.ts'
import { parseStoredSettings } from '../../control-plane/config.ts'
import { listRegistryAgents } from '../../control-plane/registry.repository.ts'
import { findSettingJson, upsertSetting } from '../../control-plane/settings.repository.ts'
import { versionRow } from '../../control-plane/versions.service.ts'
import { pushDesired } from '../../control-plane/workflows/agents.service.ts'
import type { ManagementCall } from '../../control-plane/workflows/agents.service.ts'
import { errorText } from '../../lib/errors.ts'
import { runBatch } from '../../lib/reylo.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import type { ApplyResult, McpToolSelection } from '../../protocol.ts'
import { findCompletedMcpOAuthResult } from '../authorization/oauth.repository.ts'
import { listMcpServerCredentials } from '../authorization/vault.repository.ts'
import {
  commitMcpSyncPolicyStatement,
  findWorkingAgent,
  listMcpConfigUsers,
  requireMcpTransition,
  updateMcpServerSyncPolicyStatement,
} from './catalog.repository.ts'
import { listMcpCatalog, mcpCatalogTools, mcpServer } from './catalog.service.ts'
import { isReadOnlyMcpTool } from './definitions.ts'
import { assignMcp, creationAssignmentId, discoverMcp, unassignMcp } from './servers.service.ts'
import type { McpSyncPolicyFence } from './servers.service.ts'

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

type AgentMcpEntries = { selected: McpToolSelection[]; tools: string[]; disabled: boolean }

function readAgentMcpEntries(settingsJson: string, serverId: string): AgentMcpEntries {
  const settings = parseStoredSettings(JSON.parse(settingsJson))
  return {
    selected: (settings.mcp ?? []).filter((entry) => entry.serverId === serverId),
    tools: settings.tools,
    disabled: settings.disabledMcpServerIds?.includes(serverId) ?? false,
  }
}

function selectionPolicy(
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

function selectionMatches(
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

async function resolvePinnedCredentialId(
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

async function isTargetVersionApplied(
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
export async function applyServerSyncPolicyToActiveAgents(
  call: ManagementCall,
  kek: string,
  serverId: string,
  preferredCredentialId?: string,
  expectedSyncVersion?: number,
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

  const activeAgents = await listRegistryAgents(call.db, { kind: 'working', status: 'active' })
  if (expectedSyncVersion !== undefined && server.syncVersion !== expectedSyncVersion) {
    return {
      committedAgents: 0,
      appliedAgents: 0,
      pendingAgents: 0,
      failedAgents: activeAgents.length,
      assignedAgents: 0,
    }
  }

  const validTools = tools.filter((tool) => tool.rejection === null && tool.present)
  const validToolIds = new Set(validTools.map((tool) => tool.toolId))
  const policy = selectionPolicy(server, validTools)
  const savedIds = parseSyncToolIds(server.syncToolIdsJson) ?? []
  const enabledToolIds = [...new Set(savedIds.filter((id) => validToolIds.has(id)))]
  const readOnly = server.syncReadOnly
  const fence: McpSyncPolicyFence = {
    revision: server.revision,
    syncVersion: server.syncVersion,
    expectedCatalogVersion: server.catalogVersion,
    requireEnabled: true,
    requireSyncEnabled: true,
    preserveDenies: true,
  }

  const activeCredentialId =
    enabledToolIds.length > 0
      ? await resolvePinnedCredentialId(
          call,
          serverId,
          preferredCredentialId ?? server.syncCredentialId,
        )
      : undefined
  if (enabledToolIds.length > 0 && !activeCredentialId) {
    return {
      committedAgents: 0,
      appliedAgents: 0,
      pendingAgents: 0,
      failedAgents: activeAgents.length,
      assignedAgents: 0,
    }
  }

  let committedAgents = 0
  let appliedAgents = 0
  let pendingAgents = 0
  let failedAgents = 0

  for (let index = 0; index < activeAgents.length; index += 1) {
    const agent = activeAgents[index]
    if (!agent) continue

    let current: AgentMcpEntries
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
      const matchesEmpty = (entries: AgentMcpEntries) => entries.selected.length === 0
      if (current.selected.length === 0) {
        committedAgents += 1
        if (agent.appliedVersion >= agent.currentVersion) {
          appliedAgents += 1
        } else {
          const apply = await pushDesired(call, agent.agentId).catch(() => undefined)
          if (
            await isTargetVersionApplied(
              call,
              agent.agentId,
              serverId,
              agent.currentVersion,
              apply,
              matchesEmpty,
            )
          ) {
            appliedAgents += 1
          } else {
            pendingAgents += 1
          }
        }
        continue
      }
      try {
        const res = await unassignMcp(call, agent.agentId, serverId, fence)
        committedAgents += 1
        if (
          await isTargetVersionApplied(
            call,
            agent.agentId,
            serverId,
            res.version,
            res.apply,
            matchesEmpty,
          )
        ) {
          appliedAgents += 1
        } else {
          pendingAgents += 1
        }
      } catch (error) {
        if (/mcp_commit_authorized/u.test(errorText(error))) {
          const latest = await mcpServer(call.db, serverId)
          if (
            !latest.enabled ||
            !latest.syncEnabled ||
            !latest.catalogDigest ||
            latest.revision !== server.revision ||
            latest.syncVersion !== server.syncVersion ||
            latest.catalogVersion !== server.catalogVersion
          ) {
            failedAgents += activeAgents.length - index
            break
          }
        }
        failedAgents += 1
      }
      continue
    }

    if (!activeCredentialId) {
      failedAgents += 1
      continue
    }

    const expectedSelection = {
      serverRevision: server.revision,
      credentialId: activeCredentialId,
      toolIds: enabledToolIds,
      policy,
    }
    const matchesSelected = (entries: AgentMcpEntries) =>
      selectionMatches(entries, expectedSelection)

    if (matchesSelected(current)) {
      committedAgents += 1
      if (agent.appliedVersion >= agent.currentVersion) {
        appliedAgents += 1
      } else {
        const apply = await pushDesired(call, agent.agentId).catch(() => undefined)
        if (
          await isTargetVersionApplied(
            call,
            agent.agentId,
            serverId,
            agent.currentVersion,
            apply,
            matchesSelected,
          )
        ) {
          appliedAgents += 1
        } else {
          pendingAgents += 1
        }
      }
      continue
    }

    try {
      const res = await assignMcp(
        call,
        kek,
        {
          serverId,
          credentialId: activeCredentialId,
          agentId: agent.agentId,
          toolIds: enabledToolIds,
          catalogDigest: server.catalogDigest,
          readOnly,
        },
        undefined,
        fence,
      )
      committedAgents += 1
      if (
        await isTargetVersionApplied(
          call,
          agent.agentId,
          serverId,
          res.version,
          res.apply,
          matchesSelected,
        )
      ) {
        appliedAgents += 1
      } else {
        pendingAgents += 1
      }
    } catch (error) {
      if (/mcp_commit_authorized/u.test(errorText(error))) {
        const latest = await mcpServer(call.db, serverId)
        if (
          !latest.enabled ||
          !latest.syncEnabled ||
          !latest.catalogDigest ||
          latest.revision !== server.revision ||
          latest.syncVersion !== server.syncVersion ||
          latest.catalogVersion !== server.catalogVersion
        ) {
          failedAgents += activeAgents.length - index
          break
        }
      }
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

/**
 * Strip prior MCP assignments that conflict with the saved policy before lifting a disabled
 * server's execution stop so re-enabling cannot reopen removed or downgraded tool access.
 */
export async function reconcileDisabledServerBeforeEnable(
  call: ManagementCall,
  server: Awaited<ReturnType<typeof mcpServer>>,
): Promise<void> {
  if (server.enabled || !server.syncEnabled) return
  const tools = await mcpCatalogTools(call.db, server.serverId)
  const validTools = tools.filter((tool) => tool.rejection === null && tool.present)
  const validToolIds = new Set(validTools.map((tool) => tool.toolId))
  const policy = selectionPolicy(server, validTools)
  const savedIds = parseSyncToolIds(server.syncToolIdsJson) ?? []
  const enabledToolIds = [...new Set(savedIds.filter((id) => validToolIds.has(id)))]
  const activeCredentialId =
    enabledToolIds.length > 0
      ? await resolvePinnedCredentialId(call, server.serverId, server.syncCredentialId)
      : undefined
  const workingAgents = (await listRegistryAgents(call.db, { kind: 'working' })).filter(
    (agent) => agent.status !== 'deleting' && agent.status !== 'deleted',
  )
  const fence: McpSyncPolicyFence = {
    revision: server.revision,
    syncVersion: server.syncVersion,
    expectedCatalogVersion: server.catalogVersion,
    requireEnabled: false,
    requireSyncEnabled: true,
    preserveDenies: true,
  }

  for (const agent of workingAgents) {
    let current: AgentMcpEntries
    try {
      const previous = await versionRow(call.db, agent.agentId, agent.currentVersion)
      if (!previous) throw new Error('mcp_sync_reconcile_failed')
      current = readAgentMcpEntries(previous.settingsJson, server.serverId)
    } catch {
      throw new Error('mcp_sync_reconcile_failed')
    }
    if (current.selected.length === 0) continue

    const matchesPolicy =
      enabledToolIds.length > 0 &&
      activeCredentialId !== undefined &&
      selectionMatches(current, {
        serverRevision: server.revision,
        credentialId: activeCredentialId,
        toolIds: enabledToolIds,
        policy,
      })
    if (matchesPolicy) continue

    try {
      await unassignMcp(call, agent.agentId, server.serverId, fence)
    } catch {
      throw new Error('mcp_sync_reconcile_failed')
    }
  }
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
    transactionId?: string
    discover?: boolean
    toolIds?: string[]
    readOnly?: boolean
    optIn?: boolean
  },
) {
  let requestedCredentialId = input.credentialId
  let fromOAuthTransaction = false
  if (requestedCredentialId === undefined && input.transactionId !== undefined) {
    const completed = await findCompletedMcpOAuthResult(call.db, input.transactionId)
    if (!completed || completed.serverId !== input.serverId) {
      throw new Error('mcp_credential_unavailable')
    }
    requestedCredentialId = completed.credentialId
    fromOAuthTransaction = true
  }
  if (requestedCredentialId !== undefined) {
    const credentials = await listMcpServerCredentials(call.db, input.serverId)
    const matched = credentials.find((item) => item.credentialId === requestedCredentialId)
    if (matched?.status !== 'active') {
      throw new Error('mcp_credential_unavailable')
    }
    if (fromOAuthTransaction) {
      const currentServer = await mcpServer(call.db, input.serverId)
      if (
        currentServer.syncCredentialId &&
        currentServer.syncCredentialId > requestedCredentialId &&
        credentials.some(
          (item) =>
            item.credentialId === currentServer.syncCredentialId && item.status === 'active',
        )
      ) {
        throw new Error('mcp_server_changed')
      }
    }
  }

  if (input.discover !== false) {
    const beforeDiscover = await mcpServer(call.db, input.serverId)
    const discoveryCredId =
      requestedCredentialId !== undefined
        ? requestedCredentialId
        : await resolvePinnedCredentialId(
            call,
            input.serverId,
            beforeDiscover.syncEnabled ? beforeDiscover.syncCredentialId : null,
          )
    await discoverMcp(call, kek, input.serverId, discoveryCredId)
  }

  const server = await mcpServer(call.db, input.serverId)
  const tools = await mcpCatalogTools(call.db, input.serverId)
  const validToolIds = new Set(
    tools.filter((tool) => tool.rejection === null && tool.present).map((t) => t.toolId),
  )

  if (input.toolIds?.some((id) => !validToolIds.has(id))) {
    throw new Error('mcp_tool_selection_stale')
  }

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
  let persistedToolIds: string[]
  let enabledToolIds: string[]
  if (input.toolIds !== undefined) {
    persistedToolIds = [...new Set(input.toolIds)]
    enabledToolIds = persistedToolIds
  } else if (existingSavedIds !== undefined) {
    persistedToolIds = [...new Set(existingSavedIds)]
    enabledToolIds = persistedToolIds.filter((id) => validToolIds.has(id))
  } else {
    persistedToolIds = [...validToolIds]
    enabledToolIds = persistedToolIds
  }

  const readOnly =
    input.readOnly ??
    (server.syncEnabled
      ? server.syncReadOnly
      : (await listMcpConfigUsers(call.db, server.serverId)).some((user) => user.readOnly === 1))

  const credentials = await listMcpServerCredentials(call.db, server.serverId)
  let nextSyncCredentialId: string | null
  if (requestedCredentialId !== undefined) {
    const matched = credentials.find((item) => item.credentialId === requestedCredentialId)
    if (matched?.status !== 'active') {
      throw new Error('mcp_credential_unavailable')
    }
    if (
      fromOAuthTransaction &&
      server.syncCredentialId &&
      server.syncCredentialId > requestedCredentialId &&
      credentials.some(
        (item) => item.credentialId === server.syncCredentialId && item.status === 'active',
      )
    ) {
      throw new Error('mcp_server_changed')
    }
    nextSyncCredentialId = requestedCredentialId
  } else if (server.syncEnabled && server.syncCredentialId !== null) {
    nextSyncCredentialId = server.syncCredentialId
  } else {
    const active = credentials.filter((item) => item.status === 'active')
    nextSyncCredentialId = active[0]?.credentialId ?? null
  }

  const expectedCatalogVersion =
    input.toolIds && input.toolIds.length > 0 ? server.catalogVersion : null

  try {
    await runBatch(call.db, [
      ...requireMcpTransition(
        call.db,
        updateMcpServerSyncPolicyStatement(call.db, {
          syncToolIdsJson: JSON.stringify(persistedToolIds),
          syncReadOnly: readOnly,
          syncCredentialId: nextSyncCredentialId,
          updatedAt: call.now,
          serverId: server.serverId,
          revision: server.revision,
          expectedSyncVersion: server.syncVersion,
          expectedCatalogVersion,
        }),
        uuidv7(),
        Date.now(),
      ),
      commitMcpSyncPolicyStatement(call.db, {
        operationId: uuidv7(),
        serverId: server.serverId,
        revision: server.revision,
        syncVersion: server.syncVersion + 1,
        requireEnabled: false,
        requireSyncEnabled: true,
        expectedCatalogVersion,
        createdAt: Date.now(),
      }),
      auditStatement(call.db, {
        opId: uuidv7(),
        at: call.now,
        source: call.source,
        action: 'mcp.sync_policy',
        targetKind: 'system',
        targetId: server.serverId,
        detail: {
          revision: server.revision,
          syncVersion: server.syncVersion + 1,
          toolIds: persistedToolIds,
          enabledToolIds,
          readOnly,
          enabled: server.enabled,
          credentialId: nextSyncCredentialId,
        },
      }),
    ])
  } catch (error) {
    if (expectedCatalogVersion !== null && /mcp_commit_authorized/u.test(errorText(error))) {
      const latest = await mcpServer(call.db, server.serverId).catch(() => null)
      if (latest && latest.catalogVersion !== server.catalogVersion) {
        throw new Error('mcp_tool_selection_stale')
      }
    }
    throw error
  }

  const counts = await applyServerSyncPolicyToActiveAgents(
    call,
    kek,
    server.serverId,
    nextSyncCredentialId ?? undefined,
    server.syncVersion + 1,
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

export type ApprovedMcpServer = {
  serverId: string
  revision: number
  syncVersion: number
  catalogDigest: string | null
}

/** Best-effort fleet sync. A chat creation approval limits this pass, not later operator changes. */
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

const MCP_FLEET_SYNC_BATCH = 50
const MCP_SYNC_CURSOR_KEY = 'mcp_sync_cursor'

async function readMcpSyncCursor(call: ManagementCall): Promise<string> {
  const raw = await findSettingJson(call.db, MCP_SYNC_CURSOR_KEY)
  if (raw === undefined) return ''
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'string' ? parsed : ''
  } catch {
    return ''
  }
}

async function writeMcpSyncCursor(call: ManagementCall, agentId: string): Promise<void> {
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
