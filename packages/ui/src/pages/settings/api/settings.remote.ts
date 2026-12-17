import { dev } from '$app/env'
import { command, getRequestEvent, query } from '$app/server'
import { error } from '@sveltejs/kit'
import * as v from 'valibot'
import { isServiceRefusal } from '#shared/api/failure.js'
import {
  McpAssignResultSchema,
  McpAttachResultSchema,
  McpAuthStatusSchema,
  McpBearerResultSchema,
  McpClientDocumentSchema,
  McpClientRegistrationResultSchema,
  McpDisconnectResultSchema,
  McpDiscoverResultSchema,
  McpInitialTokenResultSchema,
  McpManageStatusSchema,
  McpOAuthCompleteSchema,
  McpPreparationSchema,
  McpServerSchema,
  McpSyncResultSchema,
  parseMcpSyncToolIds,
  type McpAgentAssignmentSummary,
  type McpClientDocument,
  type McpServerSummary,
} from '#shared/lib/mcp.js'
import { agentService } from '#shared/server/agent-service.server.js'
import {
  ensureMcpBrowserNonce,
  readMcpBrowserNonce,
  requireSameOrigin,
} from '#shared/server/mcp-oauth.server.js'
import { summarizeMcpServer, syncMcpServerToAgents } from '#shared/server/mcp-sync.server.js'
import { HISTORY_PAGE } from '../model/admin.js'
import {
  CallbackInput,
  ConfigComment,
  DisplayName,
  LoginOption,
  Provider,
  Secret,
  SettingsJson,
  Slug,
} from '../model/inputs.js'
import type { AgentSummary, UsageQuery } from '@kodama/agents/protocol'

const AgentId = v.pipe(v.string(), v.uuid())
const ServerId = v.pipe(v.string(), v.uuid())
const ServerBinding = {
  serverId: ServerId,
  expectedRevision: v.pipe(v.number(), v.integer(), v.minValue(1)),
}
const CredentialId = v.pipe(v.string(), v.uuid())
const Version = v.pipe(v.number(), v.integer(), v.minValue(1))
const RequestId = v.pipe(v.string(), v.uuid())

function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure)
}

async function attempt<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (failure) {
    error(isServiceRefusal(failure) ? 400 : 502, messageOf(failure))
  }
}

export const adminAgents = query(() => attempt(() => agentService().listAgents()))

export const agentConfig = query(AgentId, (agentId) =>
  attempt(async () => {
    const rpc = agentService()
    const agent = await rpc.getAgent(agentId)
    const removed = agent.status === 'deleting' || agent.status === 'deleted'
    const [config, history] = removed
      ? [undefined, []]
      : await Promise.all([
          rpc.getConfig(agentId),
          rpc.configHistory(agentId, { limit: HISTORY_PAGE }),
        ])
    return { agent, config, history }
  }),
)

export const configHistoryPage = query(
  v.object({ agentId: AgentId, before: v.pipe(v.number(), v.integer(), v.minValue(2)) }),
  ({ agentId, before }) =>
    attempt(() => agentService().configHistory(agentId, { before, limit: HISTORY_PAGE })),
)

export const renameAgent = command(
  v.object({
    agentId: AgentId,
    displayName: v.optional(DisplayName),
    slug: v.optional(v.union([Slug, v.literal('')])),
  }),
  async ({ agentId, displayName, slug }) => {
    return attempt(() =>
      agentService().renameAgent(agentId, {
        ...(displayName === undefined ? {} : { displayName }),
        ...(slug === undefined ? {} : { slug: slug === '' ? null : slug }),
      }),
    )
  },
)

const LifecycleAction = v.picklist(['pause', 'resume', 'archive', 'restore', 'delete'])

export const moveAgent = command(
  v.object({ agentId: AgentId, action: LifecycleAction }),
  async ({ agentId, action }) => {
    const rpc = agentService()
    return attempt(async () => {
      let result: AgentSummary
      switch (action) {
        case 'pause':
          result = await rpc.pauseAgent(agentId)
          break
        case 'resume':
          result = await rpc.resumeAgent(agentId)
          break
        case 'archive':
          result = await rpc.archiveAgent(agentId)
          break
        case 'restore':
          result = await rpc.restoreAgent(agentId)
          break
        case 'delete':
          result = await rpc.deleteAgent(agentId)
          break
      }
      return result
    })
  },
)

export const writeConfig = command(
  v.object({
    requestId: RequestId,
    agentId: AgentId,
    expectedVersion: Version,
    settingsJson: SettingsJson,
    comment: v.optional(ConfigComment),
  }),
  ({ requestId, agentId, expectedVersion, settingsJson: settings, comment }) =>
    attempt(() =>
      agentService().updateConfig(agentId, {
        requestId,
        expectedVersion,
        settings,
        ...(comment ? { comment } : {}),
      }),
    ),
)

export const rollbackConfig = command(
  v.object({
    requestId: RequestId,
    agentId: AgentId,
    toVersion: Version,
    expectedVersion: Version,
  }),
  async ({ requestId, agentId, toVersion, expectedVersion }) => {
    return attempt(() =>
      agentService().rollbackConfig(agentId, {
        requestId,
        toVersion,
        expectedVersion,
      }),
    )
  },
)

export const credentials = query(() => attempt(() => agentService().listCredentials()))

export const credentialCoverage = query(CredentialId, (credentialId) =>
  attempt(() => agentService().credentialCoverage(credentialId)),
)

export const readCoverage = command(CredentialId, (credentialId) =>
  attempt(() => agentService().credentialCoverage(credentialId)),
)

export const readCredentials = command(() => attempt(() => agentService().listCredentials()))

export const registerCredential = command(
  v.object({
    expectedCredentialId: v.nullable(CredentialId),
    requestId: RequestId,
    provider: Provider,
    secret: Secret,
  }),
  (request) => attempt(() => agentService().putCredential(request)),
)

/** Pi's providers, which of them are subscriptions, and which one new agents use. */
export const providerCatalog = query(() => attempt(() => agentService().providerCatalog()))

/** Save or clear the model native web_search uses for one provider. */
export const setProviderSearchModel = command(
  v.object({
    provider: Provider,
    searchModel: v.nullable(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(256))),
  }),
  async (request) => {
    try {
      return await attempt(() => agentService().setProviderSearchModel(request))
    } finally {
      await providerCatalog().refresh()
    }
  },
)

/** Confirm a stored credential can authenticate, without returning the secret. */
export const probeCredential = command(Provider, (provider) =>
  attempt(() => agentService().probeCredential(provider)),
)

export const startSubscriptionLogin = command(
  v.object({
    provider: Provider,
    clientId: v.optional(LoginOption),
    clientSecret: v.optional(LoginOption),
    enterpriseDomain: v.optional(LoginOption),
    gateway: v.optional(LoginOption),
    expectedCredentialId: v.optional(v.nullable(CredentialId)),
  }),
  (request) => attempt(() => agentService().startSubscriptionLogin(request)),
)

export const finishSubscriptionLogin = command(
  v.object({
    expectedCredentialId: v.nullable(CredentialId),
    login: v.pipe(v.string(), v.maxLength(8192)),
    callbackUrl: CallbackInput,
  }),
  (request) => attempt(() => agentService().finishSubscriptionLogin(request)),
)

export const revokeReviewedCredential = command(
  v.object({ credentialId: CredentialId, reviewedAgents: v.array(AgentId) }),
  async ({ credentialId, reviewedAgents }) => {
    try {
      return await attempt(() =>
        agentService().revokeReviewedCredential(credentialId, reviewedAgents),
      )
    } finally {
      void credentialCoverage(credentialId).refresh()
    }
  },
)

const UsageRange = v.object({
  from: v.pipe(v.string(), v.isoDate()),
  to: v.pipe(v.string(), v.isoDate()),
  groupBy: v.picklist(['day', 'agent', 'credential', 'model']),
  agentId: v.optional(AgentId),
})

function readUsage(request: UsageQuery) {
  return attempt(() => agentService().usage({ ...request, limit: 200 }))
}

export const usage = query(UsageRange, readUsage)

export const readUsagePage = command(
  v.object({ ...UsageRange.entries, cursor: v.pipe(v.string(), v.maxLength(1_000)) }),
  readUsage,
)

export const audit = query(
  v.object({
    targetId: v.optional(v.pipe(v.string(), v.maxLength(128))),
    before: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
  }),
  async (request) =>
    attempt(() =>
      agentService().audit({
        limit: 50,
        ...(request.targetId ? { targetId: request.targetId } : {}),
        ...(request.before ? { before: request.before } : {}),
      }),
    ),
)

export const consistency = query(() =>
  attempt(async () => (await agentService().consistencyReport()) ?? null),
)

export const runConsistency = command(() => attempt(() => agentService().checkConsistency()))

function requireSameOriginCommand() {
  const event = getRequestEvent()
  requireSameOrigin(event.request, event.url)
  return event
}

/** Shared MCP server catalog, connection/tool summaries, and public UI OAuth metadata status. */
export const mcpCatalog = query(() =>
  attempt(async () => {
    const rpc = agentService()
    const [rawServers, agents] = await Promise.all([
      rpc.mcpManage({ operation: 'list' }),
      rpc.listAgents({ kind: 'working' }),
    ])
    const servers = v.parse(v.array(McpServerSchema), rawServers)
    const activeAgents = agents.filter((agent) => agent.status === 'active')
    const configResults = await Promise.allSettled(
      activeAgents.map((agent) => rpc.getConfig(agent.agentId)),
    )
    const activeConfigs = configResults.flatMap((entry) =>
      entry.status === 'fulfilled' ? [entry.value] : [],
    )
    const summaryEntries = await Promise.all(
      servers.map(async (server) => {
        try {
          const summary = await summarizeMcpServer(rpc, server.serverId, activeConfigs)
          return [server.serverId, summary] as const
        } catch {
          return [
            server.serverId,
            { authStatus: 'unconnected' as const, activeToolCount: 0, totalToolCount: 0 },
          ] as const
        }
      }),
    )
    const summaries: Record<string, McpServerSummary> = Object.fromEntries(summaryEntries)

    let clientMetadata: McpClientDocument | null = null
    try {
      clientMetadata = v.parse(
        McpClientDocumentSchema,
        await rpc.mcpAuth({ operation: 'metadata' }),
      )
    } catch (failure) {
      if (
        !(
          failure instanceof Error &&
          (failure.message === 'mcp_ui_origin_invalid' ||
            failure.message === 'mcp_endpoint_invalid')
        )
      ) {
        throw failure
      }
    }
    return { servers, summaries, clientMetadata }
  }),
)

/** One MCP server's status, vetted tools, credential metadata, recent OAuth transactions, and global tool state. */
export const mcpServerDetail = query(ServerId, (serverId) =>
  attempt(async () => {
    const rpc = agentService()
    const [rawStatus, rawAuth, agents] = await Promise.all([
      rpc.mcpManage({ operation: 'status', serverId }),
      rpc.mcpAuth({ operation: 'status', serverId }),
      rpc.listAgents({ kind: 'working' }),
    ])
    const managed = v.parse(McpManageStatusSchema, rawStatus)
    const auth = v.parse(McpAuthStatusSchema, rawAuth)
    const readableAgents = agents.filter(
      (agent) => agent.status !== 'deleting' && agent.status !== 'deleted',
    )
    const configs = await Promise.allSettled(
      readableAgents.map(async (agent) => ({
        agent,
        config: await rpc.getConfig(agent.agentId),
      })),
    )
    const assignments: McpAgentAssignmentSummary[] = []
    for (const entry of configs) {
      if (entry.status !== 'fulfilled') continue
      const enabledTools = new Set(entry.value.config.settings.tools)
      const selected = (entry.value.config.settings.mcp ?? []).filter(
        (selection) => selection.serverId === serverId && enabledTools.has(selection.modelName),
      )
      const first = selected[0]
      if (!first) continue
      assignments.push({
        agentId: entry.value.agent.agentId,
        displayName: entry.value.agent.displayName,
        status: entry.value.agent.status,
        credentialId: first.credentialId,
        readOnly: selected.every((selection) => selection.readOnly !== false),
        toolIds: selected.map((selection) => selection.toolId),
        modelNames: selected.map((selection) => selection.modelName),
      })
    }
    const validToolIds = new Set(
      managed.tools
        .filter((tool) => tool.rejection === null && tool.present)
        .map((tool) => tool.toolId),
    )
    const firstActive = assignments.find((item) => item.status === 'active') ?? assignments[0]
    const savedToolIds = managed.server.syncEnabled
      ? parseMcpSyncToolIds(managed.server.syncToolIdsJson)
      : undefined
    const enabledToolIds =
      savedToolIds !== undefined
        ? savedToolIds.filter((id) => validToolIds.has(id))
        : firstActive
          ? firstActive.toolIds.filter((id) => validToolIds.has(id))
          : []
    const readOnly = managed.server.syncEnabled
      ? managed.server.syncReadOnly
      : (firstActive?.readOnly ?? true)
    return {
      server: managed.server,
      tools: managed.tools,
      credentials: auth.credentials,
      transactions: auth.transactions,
      assignments,
      enabledToolIds,
      readOnly,
    }
  }),
)

/** Register a new remote HTTPS MCP server in the shared catalog (disabled until vetted). */
export const addMcpServer = command(
  v.object({
    name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(128)),
    endpoint: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(4_096)),
  }),
  (request) => {
    requireSameOriginCommand()
    return attempt(async () =>
      v.parse(McpServerSchema, await agentService().mcpManage({ operation: 'add', ...request })),
    )
  },
)

/** Update an MCP server's display name, endpoint, or enabled flag. */
export const updateMcpServer = command(
  v.object({
    ...ServerBinding,
    name: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(128))),
    endpoint: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(4_096))),
    enabled: v.optional(v.boolean()),
  }),
  (request) => {
    requireSameOriginCommand()
    return attempt(async () =>
      v.parse(McpServerSchema, await agentService().mcpManage({ operation: 'update', ...request })),
    )
  },
)

export const deleteMcpServer = command(v.object(ServerBinding), (request) => {
  requireSameOriginCommand()
  return attempt(async () =>
    v.parse(
      v.object({ serverId: ServerId, status: v.literal('deleted') }),
      await agentService().mcpManage({ operation: 'delete', ...request }),
    ),
  )
})

export const connectPublicMcpServer = command(v.object(ServerBinding), (request) => {
  requireSameOriginCommand()
  return attempt(async () =>
    v.parse(
      McpBearerResultSchema,
      await agentService().mcpManage({ operation: 'public', ...request }),
    ),
  )
})

/** Store a fixed Bearer token bound to an MCP server inside the encrypted vault. */
export const saveMcpBearer = command(
  v.object({
    ...ServerBinding,
    secret: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(16_384)),
  }),
  (request) => {
    requireSameOriginCommand()
    return attempt(async () =>
      v.parse(
        McpBearerResultSchema,
        await agentService().mcpManage({ operation: 'bearer', ...request }),
      ),
    )
  },
)

/** Save a preregistered OAuth client for the canonical Web UI callback URI. */
export const configureMcpClient = command(
  v.object({
    ...ServerBinding,
    issuer: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(4_096)),
    clientId: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(2_048)),
    method: v.picklist(['none', 'client_secret_basic', 'client_secret_post']),
    secret: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(16_384))),
  }),
  (request) => {
    requireSameOriginCommand()
    return attempt(async () => {
      const rpc = agentService()
      const metadata = v.parse(
        McpClientDocumentSchema,
        await rpc.mcpAuth({ operation: 'metadata' }),
      )
      const redirectUri = metadata.redirect_uris[0]
      if (!redirectUri) throw new Error('mcp_ui_origin_invalid')
      const raw = await rpc.mcpAuth({
        operation: 'client',
        serverId: request.serverId,
        expectedRevision: request.expectedRevision,
        client: {
          issuer: request.issuer,
          clientId: request.clientId,
          method: request.method,
          redirectUri,
          registration: 'preregistered',
        },
        ...(request.secret ? { secret: request.secret } : {}),
      })
      return v.parse(McpClientRegistrationResultSchema, raw)
    })
  },
)

/** Save an operator-supplied DCR initial registration token bound to issuer and endpoint. */
export const saveMcpInitialToken = command(
  v.object({
    ...ServerBinding,
    issuer: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(4_096)),
    registrationEndpoint: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(4_096)),
    secret: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(16_384)),
  }),
  (request) => {
    requireSameOriginCommand()
    return attempt(async () =>
      v.parse(
        McpInitialTokenResultSchema,
        await agentService().mcpAuth({ operation: 'initial-token', ...request }),
      ),
    )
  },
)

/** Initiate browser OAuth 2.1 PKCE and bind the session cookie before navigating to the AS. */
export const beginMcpOAuth = command(
  v.object({
    ...ServerBinding,
    issuer: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(4_096))),
    scope: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(2_048))),
    initialTokenId: v.optional(CredentialId),
    requestId: v.optional(RequestId),
  }),
  (request) => {
    const event = requireSameOriginCommand()
    return attempt(async () => {
      const browserNonce = ensureMcpBrowserNonce(event.cookies, event.url, dev)
      const raw = await agentService().mcpAuth({
        operation: 'prepare',
        serverId: request.serverId,
        expectedRevision: request.expectedRevision,
        browserNonce,
        ...(request.issuer ? { issuer: request.issuer } : {}),
        ...(request.scope ? { scope: request.scope } : {}),
        ...(request.initialTokenId ? { initialTokenId: request.initialTokenId } : {}),
        ...(request.requestId ? { requestId: request.requestId } : {}),
      })
      return v.parse(McpPreparationSchema, raw)
    })
  },
)

/** Cancel an unclaimed pending OAuth consent summary and erase its verifier. */
export const cancelMcpOAuth = command(
  v.object({
    authorizationUrl: v.pipe(v.string(), v.maxLength(8_192)),
    issuer: v.pipe(v.string(), v.maxLength(4_096)),
  }),
  async (request) => {
    const event = requireSameOriginCommand()
    const browserNonce = readMcpBrowserNonce(event.cookies, event.url, dev)
    let state: string | null = null
    try {
      state = new URL(request.authorizationUrl).searchParams.get('state')
    } catch {
      state = null
    }
    if (!browserNonce || !state) return { status: 'dismissed' as const }
    return attempt(async () => {
      v.parse(
        McpOAuthCompleteSchema,
        await agentService().mcpAuth({
          operation: 'complete',
          state,
          browserNonce,
          denied: true,
          issuer: request.issuer,
        }),
      )
      return { status: 'denied' as const }
    })
  },
)

/** Attach an active server-bound credential to a pending chat registration request. */
export const attachMcpCredential = command(
  v.object({ requestId: RequestId, credentialId: CredentialId }),
  (request) => {
    requireSameOriginCommand()
    return attempt(async () =>
      v.parse(
        McpAttachResultSchema,
        await agentService().mcpAuth({ operation: 'attach', ...request }),
      ),
    )
  },
)

/** Inspect and publish the MCP server's vetted tool catalog. */
export const discoverMcpTools = command(
  v.object({ serverId: ServerId, credentialId: v.optional(CredentialId) }),
  (request) => {
    requireSameOriginCommand()
    return attempt(async () =>
      v.parse(
        McpDiscoverResultSchema,
        await agentService().mcpManage({
          operation: 'discover',
          serverId: request.serverId,
          ...(request.credentialId ? { credentialId: request.credentialId } : {}),
        }),
      ),
    )
  },
)

/** Explicitly assign selected digest-pinned MCP tools to an active working agent. */
export const assignMcpTools = command(
  v.object({
    serverId: ServerId,
    credentialId: CredentialId,
    agentId: AgentId,
    toolIds: v.pipe(v.array(v.pipe(v.string(), v.uuid())), v.minLength(1), v.maxLength(100)),
    catalogDigest: v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/u)),
    readOnly: v.boolean(),
  }),
  (request) => {
    requireSameOriginCommand()
    return attempt(async () =>
      v.parse(
        McpAssignResultSchema,
        await agentService().mcpManage({ operation: 'assign', ...request }),
      ),
    )
  },
)

/** Remove all MCP tool selections for one server from an agent. */
export const unassignMcpTools = command(
  v.object({ serverId: ServerId, agentId: AgentId }),
  (request) => {
    requireSameOriginCommand()
    return attempt(async () =>
      v.parse(
        McpAssignResultSchema,
        await agentService().mcpManage({ operation: 'unassign', ...request }),
      ),
    )
  },
)

/** Disconnect locally first and attempt best-effort AS revocation. */
export const disconnectMcpCredential = command(
  v.object({ serverId: ServerId, credentialId: CredentialId }),
  (request) => {
    requireSameOriginCommand()
    return attempt(async () =>
      v.parse(
        McpDisconnectResultSchema,
        await agentService().mcpManage({ operation: 'disconnect', ...request }),
      ),
    )
  },
)

/** Synchronize an MCP server (discover and optionally opt-in/persist/assign across all active agents). */
export const syncMcpServer = command(
  v.object({
    serverId: ServerId,
    credentialId: v.optional(CredentialId),
    transactionId: v.optional(v.pipe(v.string(), v.uuid())),
    discover: v.optional(v.boolean()),
    toolIds: v.optional(v.pipe(v.array(v.pipe(v.string(), v.uuid())), v.maxLength(100))),
    readOnly: v.optional(v.boolean()),
    optIn: v.optional(v.boolean()),
  }),
  (request) => {
    requireSameOriginCommand()
    return attempt(async () =>
      v.parse(McpSyncResultSchema, await syncMcpServerToAgents(agentService(), request)),
    )
  },
)
