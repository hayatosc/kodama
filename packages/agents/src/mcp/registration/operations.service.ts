import * as v from 'valibot'
import { auditStatement } from '../../control-plane/audit.service.ts'
import type { ManagementCall } from '../../control-plane/workflows/agents.service.ts'
import { runBatch } from '../../lib/reylo.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { mcpUiOrigin } from '../authorization/oauth-http.ts'
import { disconnectMcp } from '../authorization/refresh.service.ts'
import { putMcpBearer } from '../authorization/vault.service.ts'
import { mcpEndpoint } from '../connection/transport.ts'
import {
  commitMcpServerStateStatement,
  commitMcpSyncPolicyStatement,
  listMcpAssignmentAgentIds,
  updateMcpServerStatement,
} from './catalog.repository.ts'
import {
  listMcpCatalog,
  mcpCatalogTools,
  mcpServer,
  registerMcpCatalog,
} from './catalog.service.ts'
import { assignMcp, discoverMcp, notifyMcpAssignments, unassignMcp } from './servers.service.ts'
import {
  applyServerSyncPolicyToActiveAgents,
  reconcileDisabledServerBeforeEnable,
  syncMcpServer,
} from './sync.service.ts'

export { unassignMcp }

const id = v.pipe(v.string(), v.uuid())
const name = v.pipe(v.string(), v.minLength(1), v.maxLength(128))
const endpoint = v.pipe(v.string(), v.transform(mcpEndpoint))
const requestSchema = v.variant('operation', [
  v.strictObject({ operation: v.literal('add'), name, endpoint }),
  v.strictObject({ operation: v.literal('list') }),
  v.strictObject({ operation: v.literal('status'), serverId: id }),
  v.strictObject({ operation: v.literal('connect'), serverId: id }),
  v.strictObject({
    operation: v.literal('update'),
    serverId: id,
    name: v.optional(name),
    endpoint: v.optional(endpoint),
    enabled: v.optional(v.boolean()),
  }),
  v.strictObject({ operation: v.literal('discover'), serverId: id, credentialId: v.optional(id) }),
  v.strictObject({
    operation: v.literal('assign'),
    serverId: id,
    credentialId: id,
    agentId: id,
    toolIds: v.pipe(v.array(id), v.minLength(1), v.maxLength(100)),
    catalogDigest: v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/u)),
    readOnly: v.optional(v.boolean(), true),
  }),
  v.strictObject({ operation: v.literal('unassign'), serverId: id, agentId: id }),
  v.strictObject({
    operation: v.literal('sync'),
    serverId: id,
    credentialId: v.optional(id),
    transactionId: v.optional(id),
    discover: v.optional(v.boolean()),
    toolIds: v.optional(v.pipe(v.array(id), v.maxLength(100))),
    readOnly: v.optional(v.boolean()),
    optIn: v.optional(v.boolean()),
  }),
  v.strictObject({
    operation: v.literal('bearer'),
    serverId: id,
    secret: v.pipe(v.string(), v.minLength(1), v.maxLength(16_384)),
  }),
  v.strictObject({ operation: v.literal('disconnect'), serverId: id, credentialId: id }),
])

export function mcpConnectLink(origin: string, serverId: string) {
  const url = new URL('/auth/mcp/connect', mcpUiOrigin(origin))
  url.searchParams.set('server', serverId)
  return { status: 'awaiting_owner_auth', url: url.href }
}

export async function manageMcp(call: ManagementCall, kek: string, origin: string, value: unknown) {
  const input = v.parse(requestSchema, value)

  switch (input.operation) {
    case 'add':
      return registerMcpCatalog(call.db, input.name, input.endpoint, call.now)
    case 'list':
      return listMcpCatalog(call.db)
    case 'status':
      return {
        server: await mcpServer(call.db, input.serverId),
        tools: await mcpCatalogTools(call.db, input.serverId),
      }
    case 'connect':
      await mcpServer(call.db, input.serverId)
      return mcpConnectLink(origin, input.serverId)
    case 'discover':
      return discoverMcp(call, kek, input.serverId, input.credentialId)
    case 'assign':
      return assignMcp(call, kek, input)
    case 'sync':
      return syncMcpServer(call, kek, input)
    case 'bearer':
      return putMcpBearer(call.db, kek, input.serverId, input.secret, call.now)
    case 'disconnect': {
      const recipients = await listMcpAssignmentAgentIds(call.db, input.credentialId)
      const result = await disconnectMcp(call.db, kek, input.serverId, input.credentialId)
      for (const recipient of recipients) {
        try {
          await call.env.AGENTS.getByName(recipient.agentId).mcpCredentialNotice(input.credentialId)
        } catch {}
      }
      return result
    }
    case 'unassign':
      return unassignMcp(call, input.agentId, input.serverId)
    case 'update': {
      const server = await mcpServer(call.db, input.serverId)
      const moved = input.endpoint !== undefined && input.endpoint !== server.endpoint
      if (input.enabled && (moved || !server.catalogDigest))
        throw new Error('mcp_discovery_required')
      const enablingFromDisabled = !moved && input.enabled === true && !server.enabled
      const reenablingSynced = enablingFromDisabled && server.syncEnabled
      if (reenablingSynced) {
        await reconcileDisabledServerBeforeEnable(call, server)
      }
      const commitNow = Date.now()
      await runBatch(call.db, [
        commitMcpServerStateStatement(call.db, {
          operationId: uuidv7(),
          serverId: server.serverId,
          revision: server.revision,
          catalogVersion: server.catalogVersion,
          createdAt: commitNow,
        }),
        ...(enablingFromDisabled
          ? [
              commitMcpSyncPolicyStatement(call.db, {
                operationId: uuidv7(),
                serverId: server.serverId,
                revision: server.revision,
                syncVersion: server.syncVersion,
                requireEnabled: false,
                requireSyncEnabled: server.syncEnabled,
                expectedCatalogVersion: server.catalogVersion,
                createdAt: commitNow,
              }),
            ]
          : []),
        updateMcpServerStatement(call.db, {
          name: input.name ?? server.name,
          endpoint: input.endpoint ?? server.endpoint,
          enabled: moved ? false : (input.enabled ?? server.enabled),
          explicitlyDisabled: input.enabled === undefined ? null : Number(!input.enabled),
          revision: server.revision + (moved ? 1 : 0),
          catalogDigest: moved ? null : server.catalogDigest,
          iconDataUrl: moved ? null : server.iconDataUrl,
          resetSyncPolicy: moved,
          catalogVersion: server.catalogVersion + 1,
          updatedAt: call.now,
          serverId: server.serverId,
        }),
        auditStatement(call.db, {
          opId: uuidv7(),
          at: call.now,
          source: call.source,
          action: 'mcp.update',
          targetKind: 'system',
          targetId: server.serverId,
          detail: { origin: 'rpc', endpointChanged: moved },
        }),
      ])
      await notifyMcpAssignments(call, server.serverId)
      const updated = await mcpServer(call.db, server.serverId)
      if (input.enabled === true && updated.enabled && updated.syncEnabled) {
        try {
          await applyServerSyncPolicyToActiveAgents(
            call,
            kek,
            updated.serverId,
            undefined,
            updated.syncVersion,
          )
        } catch {
          // The enable update already committed; operator can retry sync if needed.
        }
      }
      return updated
    }
  }
}
