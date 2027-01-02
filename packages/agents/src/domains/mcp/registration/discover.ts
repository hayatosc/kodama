import { auditStatement } from '../../registry/audit.ts'
import type { ManagementCall } from '../../registry/call.ts'
import { runBatch } from '../../../shared/reylo.ts'
import { uuidv7 } from '../../../shared/uuid.ts'
import { authorizeMcp, markMcpAuthenticationFailure } from '../authorization/refresh.ts'
import { resolveMcpServerIcon } from '../connection/icon.ts'
import { closeMcpSession, listMcpTools, openMcpSession } from '../connection/transport.ts'
import type { McpAuthorization } from '../connection/transport.ts'
import {
  commitMcpServerStateStatement,
  insertMcpDefinitionIgnoreStatement,
  listMcpToolsByServer,
  markMcpToolsAbsentStatement,
  publishMcpServerStatement,
  recordMcpInspectionError,
  requireMcpTransition,
  upsertMcpToolStatement,
} from './catalog-db.ts'
import { mcpServer } from './catalog.ts'
import { inspectMcpTool, mcpDigest } from './definitions.ts'
import { awaitMcpOwnerAuthStatement, discoverMcpRequestStatement } from './requests.ts'
import { notifyMcpAssignments } from './server-shared.ts'

export async function discoverMcp(
  call: ManagementCall,
  kek: string,
  serverId: string,
  credentialId: string | undefined,
  requestId?: string,
) {
  const server = await mcpServer(call.db, serverId)
  const signal = AbortSignal.timeout(10_000)
  const authorizeWith =
    (parentSignal: AbortSignal | undefined): McpAuthorization =>
    async (sendSignal, purpose) => {
      const authorizationSignal = parentSignal
        ? AbortSignal.any([parentSignal, sendSignal])
        : sendSignal
      const current = await mcpServer(call.db, serverId)
      if (current.revision !== server.revision) throw new Error('mcp_server_changed')
      authorizationSignal.throwIfAborted()
      if (!credentialId) return undefined
      const token = await authorizeMcp(
        call.db,
        kek,
        serverId,
        credentialId,
        server.endpoint,
        authorizationSignal,
        purpose,
      )
      authorizationSignal.throwIfAborted()
      return {
        ...token,
        onAuthenticationFailure: (failure: string, revision: number) =>
          markMcpAuthenticationFailure(call.db, serverId, credentialId, failure, revision),
      }
    }
  const authorize = authorizeWith(signal)
  const cleanupAuthorize = authorizeWith(undefined)
  let inspected: Awaited<ReturnType<typeof inspectMcpTool>>[]
  let stale = false
  let iconDataUrl: string | null = null
  try {
    const session = await openMcpSession(server.endpoint, authorize, signal)
    try {
      inspected = await Promise.all(
        (await listMcpTools(session, authorize, signal)).map(inspectMcpTool),
      )
      if (new Set(inspected.map((tool) => tool.name)).size !== inspected.length)
        throw new Error('mcp_catalog_invalid')
      iconDataUrl = await resolveMcpServerIcon(server.endpoint, session.serverIcons, signal)
    } finally {
      await closeMcpSession(session, cleanupAuthorize)
      stale = session.stale
    }
  } catch (error) {
    const code =
      error instanceof Error && /^mcp_[a-z_]+$/u.test(error.message)
        ? error.message
        : 'mcp_unavailable'
    await recordMcpInspectionError(call.db, {
      inspectionError: code,
      serverId,
      revision: server.revision,
      catalogVersion: server.catalogVersion,
    })
    throw new Error(code)
  }
  const current = await mcpServer(call.db, serverId)
  if (current.revision !== server.revision) throw new Error('mcp_server_changed')
  const previous = await listMcpToolsByServer(call.db, serverId)
  const tools = inspected.map((tool) => {
    const old = previous.find((entry) => entry.remoteName === tool.name)
    const toolId = old?.toolId ?? uuidv7()
    return {
      toolId,
      serverId,
      remoteName: tool.name,
      modelName: old?.modelName ?? `mcp_${server.shortId}_${toolId.replaceAll('-', '').slice(12)}`,
      serverRevision: server.revision,
      digest: tool.digest,
      definitionJson: JSON.stringify(tool.definition),
      rejection: tool.rejection,
      present: true,
    }
  })
  const catalogDigest = await mcpDigest(
    tools
      .map(({ toolId, digest, rejection }) => ({ toolId, digest, rejection }))
      .sort((a, b) => a.toolId.localeCompare(b.toolId)),
  )
  const transition = { serverId, revision: server.revision, now: Date.now() }
  await runBatch(call.db, [
    ...(requestId
      ? requireMcpTransition(
          call.db,
          credentialId
            ? discoverMcpRequestStatement(call.db, { ...transition, requestId, credentialId })
            : awaitMcpOwnerAuthStatement(call.db, { ...transition, requestId }),
          uuidv7(),
          transition.now,
        )
      : []),
    commitMcpServerStateStatement(call.db, {
      operationId: uuidv7(),
      serverId,
      revision: server.revision,
      catalogVersion: server.catalogVersion,
      credentialId,
      createdAt: transition.now,
    }),
    markMcpToolsAbsentStatement(call.db, serverId),
    ...tools.flatMap((tool) => [
      insertMcpDefinitionIgnoreStatement(call.db, tool.digest, tool.definitionJson),
      upsertMcpToolStatement(call.db, tool),
    ]),
    publishMcpServerStatement(call.db, {
      catalogDigest,
      catalogVersion: server.catalogVersion + 1,
      inspectedAt: call.now,
      stale,
      iconDataUrl,
      updatedAt: call.now,
      serverId,
      revision: server.revision,
    }),
    auditStatement(call.db, {
      opId: uuidv7(),
      at: call.now,
      source: call.source,
      action: 'mcp.discover',
      targetKind: 'system',
      targetId: serverId,
      detail: { revision: server.revision, catalogDigest, toolCount: tools.length },
    }),
  ])
  await notifyMcpAssignments(call, serverId)
  return { serverId, catalogDigest, inspectedAt: call.now, iconDataUrl, tools }
}
