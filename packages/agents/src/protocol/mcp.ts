import * as v from 'valibot'

const SqlBool = v.union([
  v.boolean(),
  v.pipe(
    v.union([v.literal(0), v.literal(1)]),
    v.transform((value) => value === 1),
  ),
])
export const McpUuid = v.pipe(v.string(), v.uuid())
const HttpsUrl = v.pipe(
  v.string(),
  v.check((value) => {
    try {
      return new URL(value).protocol === 'https:'
    } catch {
      return false
    }
  }),
)

/** Public client ID metadata document returned by `AgentService.mcpAuth({ operation: 'metadata' })`. */
export const McpClientDocumentSchema = v.object({
  client_id: HttpsUrl,
  client_name: v.string(),
  redirect_uris: v.array(HttpsUrl),
  grant_types: v.array(v.string()),
  response_types: v.array(v.string()),
  token_endpoint_auth_method: v.literal('none'),
})

export type McpClientDocument = v.InferOutput<typeof McpClientDocumentSchema>

/** One MCP server registration row from `mcp_servers`. */
export const McpServerSchema = v.object({
  serverId: McpUuid,
  shortId: v.string(),
  name: v.string(),
  endpoint: v.string(),
  enabled: SqlBool,
  revision: v.number(),
  catalogDigest: v.nullable(v.string()),
  catalogVersion: v.number(),
  inspectedAt: v.nullable(v.number()),
  inspectionError: v.nullable(v.string()),
  stale: SqlBool,
  iconDataUrl: v.optional(v.nullable(v.string()), null),
  syncEnabled: v.optional(SqlBool, false),
  syncToolIdsJson: v.optional(v.nullable(v.string()), null),
  syncReadOnly: v.optional(SqlBool, true),
  syncCredentialId: v.optional(v.nullable(McpUuid), null),
  syncVersion: v.optional(v.number(), 0),
  createdAt: v.number(),
  updatedAt: v.number(),
})

export type McpServer = v.InferOutput<typeof McpServerSchema>

/** One reviewed tool definition row from `mcp_tools`. */
export const McpToolSchema = v.object({
  toolId: McpUuid,
  serverId: McpUuid,
  remoteName: v.string(),
  modelName: v.string(),
  serverRevision: v.number(),
  digest: v.string(),
  definitionJson: v.string(),
  rejection: v.nullable(v.string()),
  present: SqlBool,
})

export type McpTool = v.InferOutput<typeof McpToolSchema>

/** Credential metadata for one MCP server without any token or secret material. */
export const McpServerCredentialSchema = v.object({
  credentialId: McpUuid,
  kind: v.picklist(['mcp_bearer', 'mcp_oauth']),
  status: v.picklist(['active', 'revoked', 'needs_reauth']),
  expiresAt: v.nullable(v.number()),
  authState: v.nullable(v.picklist(['reauth_required', 'scope_required', 'outcome_unknown'])),
  revision: v.number(),
  expiryKnown: v.boolean(),
})

export type McpServerCredential = v.InferOutput<typeof McpServerCredentialSchema>

/** Recent OAuth transaction row for one MCP server. */
export const McpOAuthTransactionSchema = v.object({
  transactionId: McpUuid,
  status: v.picklist(['pending', 'exchanging', 'completed', 'denied', 'reauth_required']),
  expiresAt: v.number(),
})

export type McpOAuthTransaction = v.InferOutput<typeof McpOAuthTransactionSchema>

/** Server management status returned by `AgentService.mcpManage({ operation: 'status' })`. */
export const McpManageStatusSchema = v.object({
  server: McpServerSchema,
  tools: v.array(McpToolSchema),
})

/** Server OAuth status returned by `AgentService.mcpAuth({ operation: 'status' })`. */
export const McpAuthStatusSchema = v.object({
  credentials: v.array(McpServerCredentialSchema),
  transactions: v.array(McpOAuthTransactionSchema),
})

/** Consent summary and authorization URL returned by `AgentService.mcpAuth({ operation: 'begin' })`. */
export const McpOAuthStartSchema = v.object({
  transactionId: McpUuid,
  authorizationUrl: HttpsUrl,
  expiresAt: v.number(),
  consent: v.object({
    serverId: McpUuid,
    resource: v.string(),
    issuer: v.string(),
    clientId: v.string(),
    scope: v.string(),
    redirectUri: v.string(),
  }),
})

export type McpOAuthStart = v.InferOutput<typeof McpOAuthStartSchema>

const McpSetupSchema = v.variant('setup', [
  v.object({ setup: v.literal('public') }),
  v.object({
    setup: v.literal('issuer'),
    issuers: v.array(HttpsUrl),
    publicAvailable: v.boolean(),
  }),
  v.object({
    setup: v.literal('client'),
    issuer: HttpsUrl,
    method: v.picklist(['none', 'client_secret_basic', 'client_secret_post']),
    scope: v.string(),
  }),
])
export type McpSetup = v.InferOutput<typeof McpSetupSchema>
export const McpPreparationSchema = v.union([McpOAuthStartSchema, McpSetupSchema])

/** Outcome of resuming chat-initiated discovery after OAuth or credential attachment. */
export const McpDiscoveryOutcomeSchema = v.picklist(['discovered', 'pending', 'failed'])

export type McpDiscoveryOutcome = v.InferOutput<typeof McpDiscoveryOutcomeSchema>

/** Result of `AgentService.mcpAuth({ operation: 'complete' })`. */
export const McpOAuthCompleteSchema = v.variant('status', [
  v.object({
    status: v.literal('denied'),
    transactionId: v.optional(McpUuid),
    serverId: v.optional(McpUuid),
  }),
  v.object({
    status: v.literal('completed'),
    transactionId: v.optional(McpUuid),
    serverId: v.optional(McpUuid),
    requestId: v.nullable(v.string()),
    credentialId: McpUuid,
    expiryKnown: v.boolean(),
    discovery: v.optional(McpDiscoveryOutcomeSchema),
  }),
])

export type McpOAuthComplete = v.InferOutput<typeof McpOAuthCompleteSchema>

/** Result of `AgentService.mcpAuth({ operation: 'attach' })`. */
export const McpAttachResultSchema = v.object({
  status: v.literal('completed'),
  requestId: McpUuid,
  credentialId: McpUuid,
  discovery: McpDiscoveryOutcomeSchema,
})

export type McpAttachResult = v.InferOutput<typeof McpAttachResultSchema>

/** Result of `AgentService.mcpManage({ operation: 'discover' })`. */
export const McpDiscoverResultSchema = v.object({
  serverId: McpUuid,
  catalogDigest: v.string(),
  inspectedAt: v.number(),
  iconDataUrl: v.optional(v.nullable(v.string()), null),
  tools: v.array(McpToolSchema),
})

/** Result of `AgentService.mcpManage({ operation: 'bearer' })`. */
export const McpBearerResultSchema = v.object({
  credentialId: McpUuid,
  status: v.literal('active'),
  expiryKnown: v.boolean(),
})

/** Result of `AgentService.mcpAuth({ operation: 'client' })`. */
export const McpClientRegistrationResultSchema = v.object({
  registrationId: McpUuid,
})

/** Result of `AgentService.mcpAuth({ operation: 'initial-token' })`. */
export const McpInitialTokenResultSchema = v.object({
  credentialId: McpUuid,
})

/** Result of `AgentService.mcpManage({ operation: 'disconnect' })`. */
export const McpDisconnectResultSchema = v.object({
  status: v.literal('revoked'),
  externalRevocation: v.picklist(['unavailable', 'succeeded', 'failed']),
})

export type McpDisconnectResult = v.InferOutput<typeof McpDisconnectResultSchema>

/** Result of `AgentService.mcpManage({ operation: 'assign' | 'unassign' })`. */
export const McpAssignResultSchema = v.object({
  agentId: McpUuid,
  version: v.number(),
  apply: v.optional(
    v.object({
      state: v.picklist(['applied', 'pending', 'stale', 'failed']),
      appliedVersion: v.number(),
    }),
  ),
})

export type McpAssignResult = v.InferOutput<typeof McpAssignResultSchema>

/** Per-server live connection & tool summary shown in the MCP catalog list. */
export const McpServerSummarySchema = v.object({
  authStatus: v.picklist(['connected', 'needs_reauth', 'unconnected']),
  activeToolCount: v.number(),
  totalToolCount: v.number(),
})

export type McpServerSummary = v.InferOutput<typeof McpServerSummarySchema>

/** Outcome of callback-side tool synchronization for non-chat OAuth flows. */
export const McpSyncOutcomeSchema = v.picklist([
  'synced',
  'pending',
  'disabled',
  'partial',
  'failed',
])

export type McpSyncOutcome = v.InferOutput<typeof McpSyncOutcomeSchema>

/** Result of synchronizing an MCP server's discovered tools across all active working agents. */
export const McpSyncResultSchema = v.object({
  server: McpServerSchema,
  tools: v.array(McpToolSchema),
  enabledToolIds: v.array(McpUuid),
  assignedAgents: v.number(),
  committedAgents: v.number(),
  appliedAgents: v.number(),
  pendingAgents: v.number(),
  failedAgents: v.number(),
  readOnly: v.boolean(),
})

export type McpSyncResult = v.InferOutput<typeof McpSyncResultSchema>

/** Summary of an agent's current selections for one MCP server. */
export interface McpAgentAssignmentSummary {
  agentId: string
  displayName: string
  status: string
  credentialId: string
  readOnly: boolean
  toolIds: string[]
  modelNames: string[]
}

const McpToolIdsArraySchema = v.array(McpUuid)

/** Safely parse a server's stored `syncToolIdsJson` JSON array. */
export function parseMcpSyncToolIds(json: string | null): string[] | undefined {
  if (json === null) return undefined
  try {
    const parsed = v.safeParse(McpToolIdsArraySchema, JSON.parse(json))
    return parsed.success ? parsed.output : undefined
  } catch {
    return undefined
  }
}

export type McpManageStatus = v.InferOutput<typeof McpManageStatusSchema>
export type McpAuthStatus = v.InferOutput<typeof McpAuthStatusSchema>
export type McpPreparation = v.InferOutput<typeof McpPreparationSchema>
export type McpDiscoverResult = v.InferOutput<typeof McpDiscoverResultSchema>
export type McpBearerResult = v.InferOutput<typeof McpBearerResultSchema>
export type McpClientRegistrationResult = v.InferOutput<typeof McpClientRegistrationResultSchema>
export type McpInitialTokenResult = v.InferOutput<typeof McpInitialTokenResultSchema>

export interface McpOAuthClientInput {
  issuer: string
  clientId: string
  method: 'none' | 'client_secret_basic' | 'client_secret_post'
  redirectUri: string
  registration: 'preregistered' | 'metadata' | 'dynamic' | 'preset'
}

export type McpManageRequest =
  | { operation: 'add'; name: string; endpoint: string }
  | { operation: 'list' }
  | { operation: 'status'; serverId: string }
  | { operation: 'connect'; serverId: string }
  | { operation: 'delete'; serverId: string; expectedRevision: number }
  | {
      operation: 'update'
      serverId: string
      expectedRevision?: number
      name?: string
      endpoint?: string
      enabled?: boolean
    }
  | { operation: 'discover'; serverId: string; credentialId?: string }
  | {
      operation: 'assign'
      serverId: string
      credentialId: string
      agentId: string
      toolIds: string[]
      catalogDigest: string
      readOnly?: boolean
    }
  | { operation: 'unassign'; serverId: string; agentId: string }
  | {
      operation: 'sync'
      serverId: string
      credentialId?: string
      transactionId?: string
      discover?: boolean
      toolIds?: string[]
      readOnly?: boolean
      optIn?: boolean
    }
  | { operation: 'bearer'; serverId: string; expectedRevision?: number; secret: string }
  | { operation: 'public'; serverId: string; expectedRevision: number }
  | { operation: 'disconnect'; serverId: string; credentialId: string }

interface McpAuthBeginBase {
  expectedRevision?: number
  requestId?: string
  serverId: string
  browserNonce: string
  issuer?: string
  scope?: string
  initialTokenId?: string
}

export type McpAuthRequest =
  | (McpAuthBeginBase & { operation: 'prepare' })
  | (McpAuthBeginBase & { operation: 'begin' })
  | (McpAuthBeginBase & { operation: 'begin-loopback'; loopbackRedirectUri: string })
  | {
      operation: 'complete'
      state: string
      browserNonce: string
      code?: string
      issuer?: string
      denied?: boolean
    }
  | {
      operation: 'complete-loopback'
      loopbackRedirectUri: string
      state: string
      browserNonce: string
      code?: string
      issuer?: string
      denied?: boolean
    }
  | {
      operation: 'client'
      expectedRevision?: number
      serverId: string
      client: McpOAuthClientInput
      secret?: string
    }
  | {
      operation: 'client-loopback'
      expectedRevision?: number
      serverId: string
      client: McpOAuthClientInput
      secret?: string
    }
  | { operation: 'status'; serverId: string }
  | { operation: 'metadata' }
  | {
      operation: 'initial-token'
      expectedRevision?: number
      serverId: string
      issuer: string
      registrationEndpoint: string
      secret: string
    }
  | { operation: 'attach'; requestId: string; credentialId: string }

export type McpConnectResult = { status: 'awaiting_owner_auth'; url: string }
export type McpDeleteResult = { serverId: string; status: 'deleted' }

export type McpManageResponse =
  | McpServer
  | McpServer[]
  | McpManageStatus
  | McpConnectResult
  | McpDeleteResult
  | McpDiscoverResult
  | McpAssignResult
  | McpSyncResult
  | McpBearerResult
  | McpDisconnectResult

export type McpAuthResponse =
  | McpClientDocument
  | McpAuthStatus
  | McpOAuthStart
  | McpPreparation
  | McpOAuthComplete
  | McpAttachResult
  | McpClientRegistrationResult
  | McpInitialTokenResult
