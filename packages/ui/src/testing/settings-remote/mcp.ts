import { fn } from 'storybook/test'
import { mcpIds, scenario } from '../settings.js'
import { now } from '../workspace.js'
import { answer, read } from './common.js'
import type { McpOAuthStart } from '#shared/lib/mcp.js'

export const mcpCatalog = fn(() =>
  read('mcpCatalog', () => ({
    servers: scenario.mcpServers,
    summaries: scenario.mcpSummaries,
    clientMetadata: scenario.mcpClientMetadata,
  })),
)

export const mcpServerDetail = fn((serverId: string) =>
  read('mcpServerDetail', () => {
    const found = scenario.mcpDetails[serverId]
    if (!found) throw new Error(`No mock MCP server ${serverId}`)
    return found
  }),
)

export const addMcpServer = fn((request: { name: string; endpoint: string }) => {
  const serverId = crypto.randomUUID()
  const server = {
    serverId,
    shortId: serverId.slice(-8),
    name: request.name,
    endpoint: request.endpoint,
    enabled: false,
    syncEnabled: false,
    syncCredentialId: null,
    syncVersion: 0,
    syncToolIdsJson: null,
    syncReadOnly: false,
    revision: 1,
    catalogDigest: null,
    catalogVersion: 0,
    inspectedAt: null,
    inspectionError: null,
    stale: false,
    iconDataUrl: null,
    createdAt: now.getTime(),
    updatedAt: now.getTime(),
  }
  scenario.mcpServers = [...scenario.mcpServers, server]
  return answer(server)
})

export const deleteMcpServer = fn(({ serverId }: { serverId: string }) =>
  answer({ serverId, status: 'deleted' as const }),
)
export const connectPublicMcpServer = fn(() =>
  answer({ credentialId: crypto.randomUUID(), status: 'active' as const, expiryKnown: false }),
)

export const updateMcpServer = fn(
  (request: { serverId: string; name?: string; endpoint?: string; enabled?: boolean }) => {
    const existing =
      scenario.mcpServers.find((item) => item.serverId === request.serverId) ??
      scenario.mcpDetails[request.serverId]?.server
    if (!existing) throw new Error(`No mock MCP server ${request.serverId}`)
    return answer({
      ...existing,
      ...(request.name !== undefined ? { name: request.name } : {}),
      ...(request.endpoint !== undefined ? { endpoint: request.endpoint } : {}),
      ...(request.enabled !== undefined ? { enabled: request.enabled } : {}),
      updatedAt: now.getTime(),
    })
  },
)

export const saveMcpBearer = fn((_request: { serverId: string; secret: string }) =>
  answer({
    credentialId: crypto.randomUUID(),
    status: 'active' as const,
    expiryKnown: false,
  }),
)

export const configureMcpClient = fn(
  (_request: {
    serverId: string
    issuer: string
    clientId: string
    method: 'none' | 'client_secret_basic' | 'client_secret_post'
    secret?: string
  }) => answer({ registrationId: crypto.randomUUID() }),
)

export const saveMcpInitialToken = fn(
  (_request: { serverId: string; issuer: string; registrationEndpoint: string; secret: string }) =>
    answer({ credentialId: crypto.randomUUID() }),
)

export const launchMcpAuthorization = fn<(url: string) => void>()

export const beginMcpOAuth = fn(
  (request: {
    serverId: string
    issuer?: string
    scope?: string
    initialTokenId?: string
    requestId?: string
  }): Promise<McpOAuthStart> => {
    const server =
      scenario.mcpServers.find((item) => item.serverId === request.serverId) ??
      scenario.mcpDetails[request.serverId]?.server
    const resource = server?.endpoint ?? 'https://mcp.linear.app/mcp'
    const issuer =
      request.issuer ||
      (resource.includes('github') ? 'https://github.com/login/oauth' : 'https://auth.linear.app')
    const clientId =
      scenario.mcpClientMetadata?.client_id ?? 'https://kodama.ishayato.net/oauth/mcp-client.json'
    const redirectUri =
      scenario.mcpClientMetadata?.redirect_uris[0] ??
      'https://kodama.ishayato.net/auth/mcp/callback'
    const scope = request.scope || 'read write'
    return answer({
      transactionId: mcpIds.completedTx,
      authorizationUrl: `${issuer}/authorize?client_id=${encodeURIComponent(clientId)}&state=storybook-oauth-state`,
      expiresAt: Date.now() + 600_000,
      consent: {
        serverId: request.serverId,
        resource,
        issuer,
        clientId,
        scope,
        redirectUri,
      },
    })
  },
)

export const cancelMcpOAuth = fn((_request: { authorizationUrl: string; issuer: string }) => {
  const result: { status: 'denied' | 'dismissed' } = { status: 'denied' }
  return answer(result)
})

export const attachMcpCredential = fn((request: { requestId: string; credentialId: string }) =>
  answer({
    status: 'completed' as const,
    requestId: request.requestId,
    credentialId: request.credentialId,
    discovery: 'discovered' as const,
  }),
)

export const syncMcpServer = fn(
  (request: {
    serverId: string
    credentialId?: string
    transactionId?: string
    discover?: boolean
    toolIds?: string[]
    readOnly?: boolean
    optIn?: boolean
  }) => {
    const detail = scenario.mcpDetails[request.serverId]
    if (!detail) throw new Error(`No mock MCP server ${request.serverId}`)
    const enabledToolIds =
      request.toolIds ??
      detail.tools.filter((tool) => !tool.rejection && tool.present).map((tool) => tool.toolId)
    const enabled =
      request.optIn || (request.discover !== false && detail.server.catalogDigest !== null)
        ? true
        : detail.server.enabled
    return answer({
      server: {
        ...detail.server,
        enabled,
        syncEnabled:
          request.optIn || request.toolIds !== undefined || request.readOnly !== undefined
            ? true
            : detail.server.syncEnabled,
        syncToolIdsJson:
          request.toolIds !== undefined
            ? JSON.stringify(request.toolIds)
            : detail.server.syncToolIdsJson,
        syncReadOnly: request.readOnly ?? detail.server.syncReadOnly,
        syncCredentialId: request.credentialId ?? detail.server.syncCredentialId,
        syncVersion: detail.server.syncVersion + 1,
        inspectedAt: now.getTime(),
        inspectionError: null,
        stale: false,
      },
      tools: detail.tools,
      enabledToolIds,
      committedAgents: 1,
      appliedAgents: 1,
      pendingAgents: 0,
      failedAgents: 0,
      assignedAgents: enabledToolIds.length > 0 ? 1 : 0,
      readOnly: request.readOnly ?? detail.readOnly,
    })
  },
)

export const disconnectMcpCredential = fn((_request: { serverId: string; credentialId: string }) =>
  answer({
    status: 'revoked' as const,
    externalRevocation: 'succeeded' as const,
  }),
)
