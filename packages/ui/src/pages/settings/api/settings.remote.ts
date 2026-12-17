/**
 * The settings dialog's reads and commands against `AgentService`, as SvelteKit remote functions:
 * agents and their lifecycle, configuration versions, credentials, usage, audit, and the
 * consistency report. `hooks.server.ts` has authenticated the operator; `AgentService` validates
 * every argument again.
 *
 * @module
 */

import { dev } from '$app/env'
import { command, getRequestEvent, query } from '$app/server'
import { error } from '@sveltejs/kit'
import * as v from 'valibot'
import { isServiceRefusal } from '#shared/lib/failure.js'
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
  McpOAuthStartSchema,
  McpServerSchema,
  McpSyncResultSchema,
  parseMcpSyncToolIds,
  type McpAgentAssignmentSummary,
  type McpClientDocument,
  type McpServerSummary,
} from '#shared/lib/mcp.js'
import { isRecord } from '#shared/lib/record.js'
import { agentService } from '#shared/server/agent-service.server.js'
import {
  ensureMcpBrowserNonce,
  readMcpBrowserNonce,
  requireSameOrigin,
} from '#shared/server/mcp-oauth.server.js'
import { summarizeMcpServer, syncMcpServerToAgents } from '#shared/server/mcp-sync.server.js'
import { HISTORY_PAGE, isSlug } from '../model/admin.js'
import type { AgentSettings, AgentSummary, UsageQuery } from '@kodama/agents/protocol'

const AgentId = v.pipe(v.string(), v.uuid())
const ServerId = v.pipe(v.string(), v.uuid())
const CredentialId = v.pipe(v.string(), v.uuid())
const Version = v.pipe(v.number(), v.integer(), v.minValue(1))
const Slug = v.pipe(v.string(), v.trim(), v.check(isSlug, 'Invalid slug'))
/** One submission's ID, kept by the page across retries so `AgentService` can replay it. */
const RequestId = v.pipe(v.string(), v.uuid())

/** The message of an RPC failure, for the operator; `AgentService` errors never carry secrets. */
function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure)
}

/**
 * Run an `AgentService` call. A refusal becomes a 400 and an unknown outcome a 502, both with
 * the message, so the page can tell "not done" from "may have been done".
 */
async function attempt<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (failure) {
    error(isServiceRefusal(failure) ? 400 : 502, messageOf(failure))
  }
}

/** Every registry row, newest first, with dedicated and deleted agents. */
export const adminAgents = query(() => attempt(() => agentService().listAgents()))

/** One agent's row, its desired configuration, and its versions, newest first. */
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

/** The versions of one agent older than `before`, newest first, a page at a time. */
export const configHistoryPage = query(
  v.object({ agentId: AgentId, before: v.pipe(v.number(), v.integer(), v.minValue(2)) }),
  ({ agentId, before }) =>
    attempt(() => agentService().configHistory(agentId, { before, limit: HISTORY_PAGE })),
)

/** Rename an agent; an empty slug removes it. */
export const renameAgent = command(
  v.object({
    agentId: AgentId,
    displayName: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100))),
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

/** The lifecycle moves the admin page offers. */
const LifecycleAction = v.picklist(['pause', 'resume', 'archive', 'restore', 'delete'])

/** Move an agent through its lifecycle (docs/agents.md — Lifecycle). */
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

/** A JSON object; `AgentService` validates it as settings. */
const SettingsObject = v.custom<AgentSettings>(isRecord, 'Settings must be a JSON object')

/** Write edited settings as a new version on top of `expectedVersion`. */
export const writeConfig = command(
  v.object({
    requestId: RequestId,
    agentId: AgentId,
    expectedVersion: Version,
    settingsJson: v.pipe(v.string(), v.maxLength(200_000)),
    comment: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(200))),
  }),
  async ({ requestId, agentId, expectedVersion, settingsJson, comment }) => {
    let parsed: unknown
    try {
      parsed = JSON.parse(settingsJson)
    } catch (failure) {
      error(400, `Invalid JSON: ${messageOf(failure)}`)
    }
    const settings = v.safeParse(SettingsObject, parsed)
    if (!settings.success) error(400, 'Settings must be a JSON object')
    return attempt(() =>
      agentService().updateConfig(agentId, {
        requestId,
        expectedVersion,
        settings: settings.output,
        ...(comment ? { comment } : {}),
      }),
    )
  },
)

/** Write an earlier version's settings as a new version. */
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

/** Credential metadata; never secrets. */
export const credentials = query(() => attempt(() => agentService().listCredentials()))

/** The agents whose model uses a credential's provider, before revoking it. */
export const credentialCoverage = query(CredentialId, (credentialId) =>
  attempt(() => agentService().credentialCoverage(credentialId)),
)

/**
 * The reads of {@link credentialCoverage} and {@link credentials}, answered to their own call only.
 * A query's refresh can settle with an update another command delivered, so what a revocation
 * confirms, or what tells whether one committed, is read this way.
 */
export const readCoverage = command(CredentialId, (credentialId) =>
  attempt(() => agentService().credentialCoverage(credentialId)),
)

/** See {@link readCoverage}. */
export const readCredentials = command(() => attempt(() => agentService().listCredentials()))

/**
 * Register an API key, replacing the provider's credential. The key is written once and never
 * shown again.
 */
export const registerCredential = command(
  v.object({
    expectedCredentialId: v.nullable(CredentialId),
    requestId: RequestId,
    provider: v.pipe(v.string(), v.trim(), v.regex(/^[a-z][a-z0-9-]{0,63}$/)),
    secret: v.pipe(v.string(), v.trim(), v.minLength(8), v.maxLength(16_384)),
  }),
  (request) => attempt(() => agentService().putCredential(request)),
)

/**
 * Start signing in with a ChatGPT subscription: the address to open, and the sealed login. Signing
 * in again reuses the client issued to the provider's credential.
 */
export const startSubscriptionLogin = command(
  v.object({ provider: v.literal('openai') }),
  ({ provider }) => attempt(() => agentService().startSubscriptionLogin(provider)),
)

/**
 * Register the subscription from the address the browser ended on, replacing the provider's
 * credential.
 */
export const finishSubscriptionLogin = command(
  v.object({
    expectedCredentialId: v.nullable(CredentialId),
    login: v.pipe(v.string(), v.maxLength(4096)),
    callbackUrl: v.pipe(v.string(), v.trim(), v.maxLength(8192)),
  }),
  (request) => attempt(() => agentService().finishSubscriptionLogin(request)),
)

/**
 * Revoke a credential; the agents whose model uses its provider stop until one is registered
 * again. The client rereads the list even on failure: the key may already be erased.
 */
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

/** First page of daily usage for a UTC day range, grouped one way. */
export const usage = query(UsageRange, readUsage)

/** A continuation belongs to the caller that requested it, not a shared query cache entry. */
export const readUsagePage = command(
  v.object({ ...UsageRange.entries, cursor: v.string() }),
  readUsage,
)

/** Management audit, newest first. */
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

/** The latest daily consistency report. */
export const consistency = query(() =>
  attempt(async () => (await agentService().consistencyReport()) ?? null),
)

/** Run the consistency check now. */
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
      const selected = (entry.value.config.settings.mcp ?? []).filter(
        (selection) => selection.serverId === serverId,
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
      managed.tools.filter((tool) => tool.rejection === null).map((tool) => tool.toolId),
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
    serverId: ServerId,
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

/** Store a fixed Bearer token bound to an MCP server inside the encrypted vault. */
export const saveMcpBearer = command(
  v.object({
    serverId: ServerId,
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
    serverId: ServerId,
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
    serverId: ServerId,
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
    serverId: ServerId,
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
        operation: 'begin',
        serverId: request.serverId,
        browserNonce,
        ...(request.issuer ? { issuer: request.issuer } : {}),
        ...(request.scope ? { scope: request.scope } : {}),
        ...(request.initialTokenId ? { initialTokenId: request.initialTokenId } : {}),
        ...(request.requestId ? { requestId: request.requestId } : {}),
      })
      return v.parse(McpOAuthStartSchema, raw)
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
    if (!browserNonce || !state) return { status: 'denied' as const }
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
