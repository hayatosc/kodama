import * as v from 'valibot'
import { auditStatement } from '../../control-plane/audit.service.ts'
import type { ManagementCall } from '../../control-plane/workflows/agents.service.ts'
import { errorText } from '../../lib/errors.ts'
import { runBatch } from '../../lib/reylo.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { MCP_TOOL_LIMIT } from '../../protocol.ts'
import { mcpUiOrigin } from '../authorization/oauth-http.ts'
import { disconnectMcp } from '../authorization/refresh.service.ts'
import { putMcpBearer } from '../authorization/vault.service.ts'
import { mcpEndpoint } from '../connection/transport.ts'
import {
  commitMcpServerStateStatement,
  commitMcpSyncPolicyStatement,
  listMcpAssignmentAgentIds,
  listMcpConfigUsers,
  updateMcpServerStatement,
} from './catalog.repository.ts'
import {
  catalogEndpoint,
  findCatalogServer,
  listMcpCatalog,
  mcpCatalogTools,
  mcpServer,
  registerMcpCatalog,
} from './catalog.service.ts'
import {
  assignMcp,
  discoverMcp,
  notifyMcpAssignments,
  prepareMcpReset,
  unassignMcp,
} from './servers.service.ts'
import {
  applyServerSyncPolicyToActiveAgents,
  reconcileDisabledServerBeforeEnable,
  syncMcpServer,
} from './sync.service.ts'

export { unassignMcp }

const id = v.pipe(v.string(), v.uuid())
const name = v.pipe(v.string(), v.minLength(1), v.maxLength(128))
const endpoint = v.pipe(v.string(), v.transform(mcpEndpoint))
const revision = v.pipe(v.number(), v.integer(), v.minValue(1))
const expectedRevision = v.optional(revision)
const requestSchema = v.variant('operation', [
  v.strictObject({ operation: v.literal('add'), name, endpoint }),
  v.strictObject({ operation: v.literal('list') }),
  v.strictObject({ operation: v.literal('status'), serverId: id }),
  v.strictObject({ operation: v.literal('connect'), serverId: id }),
  v.strictObject({
    operation: v.literal('delete'),
    serverId: id,
    expectedRevision: revision,
  }),
  v.strictObject({
    operation: v.literal('update'),
    expectedRevision,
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
    toolIds: v.pipe(v.array(id), v.minLength(1), v.maxLength(MCP_TOOL_LIMIT)),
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
    toolIds: v.optional(v.pipe(v.array(id), v.maxLength(MCP_TOOL_LIMIT))),
    readOnly: v.optional(v.boolean()),
    optIn: v.optional(v.boolean()),
  }),
  v.strictObject({
    operation: v.literal('bearer'),
    expectedRevision,
    serverId: id,
    secret: v.pipe(v.string(), v.minLength(1), v.maxLength(16_384)),
  }),
  v.strictObject({ operation: v.literal('public'), serverId: id, expectedRevision: revision }),
  v.strictObject({ operation: v.literal('disconnect'), serverId: id, credentialId: id }),
])

export function mcpConnectLink(origin: string, serverId: string) {
  const url = new URL('/auth/mcp/connect', mcpUiOrigin(origin))
  url.searchParams.set('server', serverId)
  return { status: 'awaiting_owner_auth', url: url.href }
}

async function commitServerChange(
  call: ManagementCall,
  server: Awaited<ReturnType<typeof mcpServer>>,
  change: 'delete' | 'move' | 'update',
  statements: D1PreparedStatement[],
) {
  const fence = commitMcpServerStateStatement(call.db, {
    operationId: uuidv7(),
    serverId: server.serverId,
    revision: server.revision,
    catalogVersion: server.catalogVersion,
    createdAt: call.now,
  })
  if (change === 'update') {
    await runBatch(call.db, [fence, ...statements])
    return notifyMcpAssignments(call, server.serverId)
  }
  // Disconnecting a credential drops assignments, but its tools can remain in desired configs.
  let users = await listMcpConfigUsers(call.db, server.serverId)
  for (let attempt = 0; ; attempt++) {
    let reset
    try {
      reset = await prepareMcpReset(call, server.serverId, change === 'delete', users)
      await runBatch(call.db, [fence, ...reset.statements, ...statements])
    } catch (error) {
      const message = errorText(error)
      if (change === 'move' && /UNIQUE constraint failed: mcp_servers\.endpoint\b/u.test(message))
        throw new Error('mcp_endpoint_in_use')
      if (!/mcp_commit_authorized|mcp_agent_unavailable|mcp_agent_config_missing/u.test(message))
        throw error
      // Retry only a shrinking selection. Keep the same server fence and never
      // include a newly assigned agent in an already confirmed reset.
      if (attempt > 0) throw new Error('mcp_server_changed')
      const current = await listMcpConfigUsers(call.db, server.serverId)
      const original = new Set(users.map((user) => user.agentId))
      if (current.length >= users.length || current.some((user) => !original.has(user.agentId)))
        throw new Error('mcp_server_changed')
      users = current
      continue
    }
    return reset.apply()
  }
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
    case 'public':
      return putMcpBearer(call.db, kek, input.serverId, null, call.now, input.expectedRevision)
    case 'bearer':
      return putMcpBearer(
        call.db,
        kek,
        input.serverId,
        input.secret,
        call.now,
        input.expectedRevision,
      )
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
    case 'delete': {
      const server = await mcpServer(call.db, input.serverId, input.expectedRevision)
      await commitServerChange(call, server, 'delete', [
        auditStatement(call.db, {
          opId: uuidv7(),
          at: call.now,
          source: call.source,
          action: 'mcp.delete',
          targetKind: 'system',
          targetId: server.serverId,
          detail: { origin: 'rpc', revision: server.revision },
        }),
      ])
      return { serverId: server.serverId, status: 'deleted' as const }
    }
    case 'update': {
      const server = await mcpServer(call.db, input.serverId, input.expectedRevision)
      const requested = catalogEndpoint(input.endpoint ?? server.endpoint)
      const moved = requested !== catalogEndpoint(server.endpoint)
      const endpoint = moved ? requested : server.endpoint
      if (moved && (await findCatalogServer(call.db, endpoint)))
        throw new Error('mcp_endpoint_in_use')
      if (input.enabled && (moved || !server.catalogDigest))
        throw new Error('mcp_discovery_required')
      const enablingFromDisabled = !moved && input.enabled === true && !server.enabled
      const reenablingSynced = enablingFromDisabled && server.syncEnabled
      if (reenablingSynced) {
        await reconcileDisabledServerBeforeEnable(call, server)
      }
      await commitServerChange(call, server, moved ? 'move' : 'update', [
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
                createdAt: Date.now(),
              }),
            ]
          : []),
        updateMcpServerStatement(call.db, {
          name: input.name ?? server.name,
          endpoint,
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
