export { applyServerSyncPolicyToActiveAgents } from './sync-apply.ts'
export { reconcileDisabledServerBeforeEnable } from './sync-reconcile.ts'

import { auditStatement } from '../../registry/audit.ts'
import type { ManagementCall } from '../../registry/call.ts'
import { errorText } from '../../../shared/errors.ts'
import { runBatch } from '../../../shared/reylo.ts'
import { uuidv7 } from '../../../shared/uuid.ts'
import { findCompletedMcpOAuthResult } from '../authorization/oauth-db.ts'
import { listMcpServerCredentials } from '../authorization/vault-db.ts'
import {
  commitMcpSyncPolicyStatement,
  listMcpConfigUsers,
  requireMcpTransition,
  updateMcpServerSyncPolicyStatement,
} from './catalog-db.ts'
import { mcpCatalogTools, mcpServer } from './catalog.ts'
import { discoverMcp } from './servers.ts'
import { parseSyncToolIds, resolvePinnedCredentialId } from './sync-policy.ts'
import { applyServerSyncPolicyToActiveAgents } from './sync-apply.ts'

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
