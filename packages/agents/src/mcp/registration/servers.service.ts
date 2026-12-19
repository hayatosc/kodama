import { auditStatement } from '../../control-plane/audit.service.ts'
import { parseSettings } from '../../control-plane/config.ts'
import { versionRow, writeVersionStatements } from '../../control-plane/versions.service.ts'
import { pushDesired } from '../../control-plane/workflows/agents.service.ts'
import type { ManagementCall } from '../../control-plane/workflows/agents.service.ts'
import { insertCredentialGrantIgnoreStatement } from '../../credentials/grants.repository.ts'
import { runBatch } from '../../lib/reylo.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { MCP_TOOL_LIMIT } from '../../protocol.ts'
import type { ApplyResult } from '../../protocol.ts'
import { authorizeMcp, markMcpAuthenticationFailure } from '../authorization/refresh.service.ts'
import { mcpToken } from '../authorization/vault.service.ts'
import { resolveMcpServerIcon } from '../connection/icon.ts'
import { closeMcpSession, listMcpTools, openMcpSession } from '../connection/transport.ts'
import type { McpAuthorization } from '../connection/transport.ts'
import {
  commitMcpAgentVersionStatement,
  commitMcpAssignStatement,
  commitMcpServerRevisionStatement,
  commitMcpServerStateStatement,
  commitMcpSyncPolicyStatement,
  deleteMcpAssignmentsByServerStatement,
  deleteUnassignedMcpGrantsStatement,
  disableMcpServerStatement,
  findWorkingAgent,
  insertMcpAssignmentStatement,
  insertMcpDefinitionIgnoreStatement,
  listMcpCatalogRecipientPage,
  listMcpNoticeRecipients,
  resetMcpServerStatements,
  listMcpToolsByServer,
  markMcpToolsAbsentStatement,
  listMcpRevocationRecipients,
  moveMcpCatalogNoticeCursor,
  moveMcpRevocationCursor,
  publishMcpServerStatement,
  recordMcpInspectionError,
  requireMcpTransition,
  upsertMcpToolStatement,
} from './catalog.repository.ts'
import { mcpCatalogTools, mcpServer } from './catalog.service.ts'
import { inspectMcpTool, isReadOnlyMcpTool, mcpDigest } from './definitions.ts'
import { consumeMcpIntent, mcpIntentAudit } from './intents.service.ts'
import type { McpIntent } from './intents.service.ts'
import {
  awaitMcpOwnerAuthStatement,
  commitMcpProposalStatement,
  discoverMcpRequestStatement,
  findMcpProposal,
} from './requests.repository.ts'

export function creationAssignmentId(agentId: string, version: number) {
  return `mcp.create-attachment:${agentId}:${version}`
}

export interface McpSyncPolicyFence {
  creationVersion?: number
  revision: number
  syncVersion: number
  expectedCatalogVersion?: number | null
  requireEnabled?: boolean
  requireSyncEnabled?: boolean
  preserveDenies?: boolean
}

async function pushDesiredSafe(
  call: ManagementCall,
  agentId: string,
  fallbackAppliedVersion: number,
): Promise<ApplyResult> {
  try {
    return await pushDesired(call, agentId)
  } catch {
    return { state: 'failed', appliedVersion: fallbackAppliedVersion }
  }
}

export async function notifyMcpAssignments(call: ManagementCall, serverId?: string) {
  const pageSize = 100
  if (serverId === undefined) {
    const recipients = await listMcpRevocationRecipients(call.db, pageSize)
    for (const recipient of recipients) {
      try {
        await call.env.AGENTS.getByName(recipient.agentId).mcpCredentialNotice(
          recipient.credentialId,
        )
      } catch {}
    }
    const last = recipients.length === pageSize ? recipients.at(-1) : undefined
    await moveMcpRevocationCursor(call.db, last?.agentId ?? '', last?.credentialId ?? '')
  }
  const recipients =
    serverId === undefined
      ? await listMcpCatalogRecipientPage(call.db, pageSize)
      : await listMcpNoticeRecipients(call.db, serverId)
  for (const recipient of recipients) {
    try {
      await call.env.AGENTS.getByName(recipient.agentId).mcpCatalogNotice(recipient.serverId)
    } catch {}
  }
  if (serverId === undefined) {
    const last = recipients.length === pageSize ? recipients.at(-1) : undefined
    await moveMcpCatalogNoticeCursor(call.db, last?.serverId ?? '', last?.agentId ?? '')
  }
}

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

export async function assignMcp(
  call: ManagementCall,
  kek: string,
  input: {
    serverId: string
    credentialId: string
    agentId: string
    toolIds: string[]
    catalogDigest: string
    readOnly?: boolean
  },
  intent?: McpIntent,
  syncPolicyFence?: McpSyncPolicyFence,
) {
  const readOnly = input.readOnly ?? true
  if (intent && !readOnly) throw new TypeError('mcp_selection_invalid')
  if (intent) {
    const instruction = intent.instruction
    if (
      instruction.operation !== 'assign' ||
      instruction.agentId !== input.agentId ||
      JSON.stringify(instruction.toolIds) !== JSON.stringify([...input.toolIds].sort())
    )
      throw new Error('mcp_intent_mismatch')
    const proposal = await findMcpProposal(call.db, instruction.proposalId)
    if (
      !proposal ||
      proposal.sourceAgentId !== intent.sourceAgentId ||
      proposal.conversationId !== intent.conversationId ||
      proposal.agentId !== input.agentId ||
      proposal.serverId !== input.serverId ||
      proposal.credentialId !== input.credentialId ||
      proposal.catalogDigest !== input.catalogDigest ||
      proposal.expiresAt <= Date.now()
    )
      throw new Error('mcp_proposal_expired')
    const toolIds: unknown = JSON.parse(proposal.toolIdsJson)
    if (!Array.isArray(toolIds) || input.toolIds.some((id) => !toolIds.includes(id)))
      throw new Error('mcp_selection_invalid')
  }
  const { server, value } = await mcpToken(call.db, kek, input.serverId, input.credentialId)
  if (!server.enabled || server.catalogDigest !== input.catalogDigest)
    throw new Error('mcp_catalog_changed')
  if (
    typeof readOnly !== 'boolean' ||
    input.toolIds.length === 0 ||
    input.toolIds.length > MCP_TOOL_LIMIT ||
    new Set(input.toolIds).size !== input.toolIds.length
  )
    throw new TypeError('mcp_selection_invalid')
  const agent = await findWorkingAgent(call.db, input.agentId)
  if (!agent || agent.status !== 'active') throw new Error('mcp_agent_unavailable')
  if (
    syncPolicyFence?.creationVersion !== undefined &&
    agent.currentVersion !== syncPolicyFence.creationVersion
  )
    throw new Error('mcp_creation_version_changed')
  const catalog = await mcpCatalogTools(call.db, input.serverId)
  const selected = input.toolIds.map((id) => {
    const tool = catalog.find((entry) => entry.toolId === id)
    if (!tool || tool.rejection || tool.serverRevision !== server.revision)
      throw new Error('mcp_tool_unavailable')
    return {
      toolId: tool.toolId,
      modelName: tool.modelName,
      digest: tool.digest,
      serverId: server.serverId,
      serverRevision: server.revision,
      credentialId: input.credentialId,
      ...(isReadOnlyMcpTool(server.endpoint, readOnly, tool.definitionJson)
        ? {}
        : { readOnly: false }),
    }
  })
  if (
    value.expiresAt !== null &&
    value.expiresAt <= call.now &&
    (value.kind !== 'mcp_oauth' || !value.refresh)
  )
    throw new Error('mcp_reauth_required')
  const previous = await versionRow(call.db, agent.agentId, agent.currentVersion)
  if (!previous) throw new Error('mcp_agent_config_missing')
  const settings = parseSettings(call.models, JSON.parse(previous.settingsJson))
  const oldNames = new Set(
    settings.mcp?.filter((tool) => tool.serverId === server.serverId).map((tool) => tool.modelName),
  )
  const selectedNames = new Set(selected.map((tool) => tool.modelName))
  const nextToolPolicy: Record<string, 'allow' | 'ask' | 'auto' | 'deny'> = {}
  for (const [name, policy] of Object.entries(settings.toolPolicy ?? {})) {
    if (
      !oldNames.has(name) ||
      (policy === 'ask' && selectedNames.has(name)) ||
      (policy === 'deny' && (syncPolicyFence?.preserveDenies || selectedNames.has(name)))
    ) {
      nextToolPolicy[name] = policy
    }
  }
  for (const tool of selected) {
    if (tool.readOnly === false) nextToolPolicy[tool.modelName] ??= 'auto'
  }
  const updated = parseSettings(call.models, {
    ...settings,
    mcp: [...(settings.mcp ?? []).filter((tool) => tool.serverId !== server.serverId), ...selected],
    tools: [
      ...settings.tools.filter((name) => !oldNames.has(name)),
      ...(settings.disabledMcpServerIds?.includes(server.serverId)
        ? []
        : selected.map((tool) => tool.modelName)),
    ],
    toolPolicy: Object.keys(nextToolPolicy).length > 0 ? nextToolPolicy : undefined,
  })
  const commitNow = Date.now()
  await runBatch(call.db, [
    commitMcpAssignStatement(call.db, {
      operationId: uuidv7(),
      serverId: server.serverId,
      revision: server.revision,
      catalogVersion: server.catalogVersion,
      agentId: agent.agentId,
      currentVersion: agent.currentVersion,
      credentialId: input.credentialId,
      createdAt: commitNow,
    }),
    ...(syncPolicyFence
      ? [
          commitMcpSyncPolicyStatement(call.db, {
            operationId: uuidv7(),
            serverId: server.serverId,
            revision: syncPolicyFence.revision,
            syncVersion: syncPolicyFence.syncVersion,
            requireEnabled: syncPolicyFence.requireEnabled ?? true,
            requireSyncEnabled: syncPolicyFence.requireSyncEnabled ?? true,
            expectedCatalogVersion: syncPolicyFence.expectedCatalogVersion ?? null,
            createdAt: commitNow,
          }),
        ]
      : []),
    ...(intent ? consumeMcpIntent(call.db, intent) : []),
    ...(intent?.instruction.operation === 'assign'
      ? [
          commitMcpProposalStatement(call.db, {
            operationId: `proposal:${intent.instruction.proposalId}`,
            proposalId: intent.instruction.proposalId,
            sourceAgentId: intent.sourceAgentId,
            conversationId: intent.conversationId,
            createdAt: commitNow,
          }),
        ]
      : []),
    ...writeVersionStatements(
      call.db,
      { source: call.source, now: call.now, opId: uuidv7() },
      agent.agentId,
      agent.currentVersion,
      updated,
      {
        comment: readOnly
          ? 'Operator selected read-only MCP tools'
          : 'Operator selected write-capable MCP tools',
      },
    ),
    deleteMcpAssignmentsByServerStatement(call.db, agent.agentId, server.serverId),
    ...selected.map(({ modelName: _name, readOnly: _readOnly, ...selection }) =>
      insertMcpAssignmentStatement(call.db, { agentId: agent.agentId, ...selection }),
    ),
    deleteUnassignedMcpGrantsStatement(call.db, agent.agentId, server.serverId),
    insertCredentialGrantIgnoreStatement(call.db, input.credentialId, agent.agentId),
    auditStatement(call.db, {
      opId:
        syncPolicyFence?.creationVersion === undefined
          ? uuidv7()
          : creationAssignmentId(agent.agentId, agent.currentVersion + 1),
      at: call.now,
      source: call.source,
      action: 'mcp.assign',
      targetKind: 'agent',
      targetId: agent.agentId,
      detail: {
        serverId: server.serverId,
        credentialId: input.credentialId,
        toolIds: input.toolIds,
        catalogDigest: input.catalogDigest,
        readOnly,
        ...(intent ? mcpIntentAudit(intent) : { origin: 'rpc' }),
      },
    }),
  ])
  const apply = intent
    ? undefined
    : await pushDesiredSafe(call, agent.agentId, agent.appliedVersion)
  return { agentId: agent.agentId, version: agent.currentVersion + 1, apply }
}

export async function disableMcp(call: ManagementCall, serverId: string) {
  const server = await mcpServer(call.db, serverId)
  await runBatch(call.db, [
    commitMcpServerRevisionStatement(call.db, {
      operationId: uuidv7(),
      serverId,
      revision: server.revision,
      createdAt: Date.now(),
    }),
    disableMcpServerStatement(call.db, {
      nextRevision: server.revision + 1,
      updatedAt: call.now,
      serverId,
      expectedRevision: server.revision,
    }),
    auditStatement(call.db, {
      opId: uuidv7(),
      at: call.now,
      source: call.source,
      action: 'mcp.disable',
      targetKind: 'system',
      targetId: serverId,
      detail: { revision: server.revision + 1 },
    }),
  ])
  await notifyMcpAssignments(call, serverId)
  return { serverId, enabled: false }
}

/** Remove the live reference before push; the old applied version is already unable to send. */
export async function unassignMcp(
  call: ManagementCall,
  agentId: string,
  serverId: string,
  syncPolicyFence?: McpSyncPolicyFence,
) {
  const plan = await prepareUnassignment(call, agentId, serverId, syncPolicyFence)
  await runBatch(call.db, plan.statements)
  return plan.apply()
}

export async function prepareMcpReset(
  call: ManagementCall,
  serverId: string,
  remove: boolean,
  users: readonly { agentId: string }[],
) {
  const plans = await Promise.all(
    users.map(({ agentId }) => prepareUnassignment(call, agentId, serverId)),
  )
  return {
    statements: [
      ...plans.flatMap((plan) => plan.statements),
      ...resetMcpServerStatements(
        call.db,
        { serverId, operationId: uuidv7(), createdAt: call.now },
        remove,
      ),
    ],
    async apply() {
      for (const plan of plans) await plan.apply()
    },
  }
}

async function prepareUnassignment(
  call: ManagementCall,
  agentId: string,
  serverId: string,
  syncPolicyFence?: McpSyncPolicyFence,
) {
  const agent = await findWorkingAgent(call.db, agentId)
  if (!agent) throw new Error('mcp_agent_unavailable')
  const previous = await versionRow(call.db, agentId, agent.currentVersion)
  if (!previous) throw new Error('mcp_agent_config_missing')
  const settings = parseSettings(call.models, JSON.parse(previous.settingsJson))
  const removed = (settings.mcp ?? []).filter((tool) => tool.serverId === serverId)
  const names = new Set(removed.map((tool) => tool.modelName))
  const nextToolPolicy: Record<string, 'allow' | 'ask' | 'auto' | 'deny'> = {}
  for (const [toolName, policy] of Object.entries(settings.toolPolicy ?? {})) {
    if (!names.has(toolName) || (syncPolicyFence?.preserveDenies && policy === 'deny')) {
      nextToolPolicy[toolName] = policy
    }
  }
  const updated = parseSettings(call.models, {
    ...settings,
    mcp: (settings.mcp ?? []).filter((tool) => tool.serverId !== serverId),
    tools: settings.tools.filter((tool) => !names.has(tool)),
    toolPolicy: Object.keys(nextToolPolicy).length > 0 ? nextToolPolicy : undefined,
  })
  const commitNow = Date.now()
  const statements = [
    commitMcpAgentVersionStatement(call.db, {
      operationId: uuidv7(),
      agentId,
      currentVersion: agent.currentVersion,
      createdAt: commitNow,
    }),
    ...(syncPolicyFence
      ? [
          commitMcpSyncPolicyStatement(call.db, {
            operationId: uuidv7(),
            serverId,
            revision: syncPolicyFence.revision,
            syncVersion: syncPolicyFence.syncVersion,
            requireEnabled: syncPolicyFence.requireEnabled ?? true,
            requireSyncEnabled: syncPolicyFence.requireSyncEnabled ?? true,
            expectedCatalogVersion: syncPolicyFence.expectedCatalogVersion ?? null,
            createdAt: commitNow,
          }),
        ]
      : []),
    ...writeVersionStatements(
      call.db,
      { source: call.source, now: call.now, opId: uuidv7() },
      agentId,
      agent.currentVersion,
      updated,
      { comment: 'Operator removed MCP assignment' },
    ),
    deleteMcpAssignmentsByServerStatement(call.db, agentId, serverId),
    deleteUnassignedMcpGrantsStatement(call.db, agentId, serverId),
    auditStatement(call.db, {
      opId: uuidv7(),
      at: call.now,
      source: call.source,
      action: 'mcp.unassign',
      targetKind: 'agent',
      targetId: agentId,
      detail: { serverId, origin: 'rpc' },
    }),
  ]
  return {
    statements,
    async apply() {
      const apply = await pushDesiredSafe(call, agentId, agent.appliedVersion)
      return { agentId, version: agent.currentVersion + 1, apply }
    },
  }
}
