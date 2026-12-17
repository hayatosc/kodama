/**
 * Mock data for the settings dialog's stories, in the shapes `AgentService` returns: registry
 * rows, configuration versions, credentials and their coverage, usage, audit, and the
 * consistency report. A story picks what the reads answer with {@link useSettings}. Never
 * imported by production code.
 *
 * @module
 */

import { ids, now } from './workspace.js'
import type {
  McpAgentAssignmentSummary,
  McpClientDocument,
  McpOAuthTransaction,
  McpServer,
  McpServerCredential,
  McpServerSummary,
  McpTool,
} from '#shared/lib/mcp.js'
import type {
  AgentSettings,
  AgentSummary,
  AuditPage,
  ConfigVersion,
  ConsistencyReport,
  CredentialCoverage,
  CredentialMetadata,
  UsageReport,
  UsageTotals,
} from '@kodama/agents/protocol'

const H = 3_600_000
const DAY = 24 * H
const at = (ago: number) => now.getTime() - ago

/** Credential IDs: each provider's credential, and an earlier openai one it replaced. */
export const credentialIds = {
  openai: '019abf00-0000-7000-8000-0000000000c1',
  anthropic: '019abf00-0000-7000-8000-0000000000c2',
  xai: '019abf00-0000-7000-8000-0000000000c4',
  replaced: '019abf00-0000-7000-8000-0000000000c5',
} as const

function agent(
  agentId: string,
  displayName: string,
  slug: string | undefined,
  status: AgentSummary['status'],
  change: Partial<AgentSummary> = {},
): AgentSummary {
  return {
    agentId,
    kind: 'working',
    displayName,
    ...(slug === undefined ? {} : { slug }),
    status,
    desiredVersion: 3,
    appliedVersion: 3,
    pending: false,
    createdAt: at(40 * DAY),
    updatedAt: at(2 * H),
    ...change,
  }
}

/** Every registry row, as `listAgents` returns them. */
export const agentRows: AgentSummary[] = [
  agent(ids.kodama, 'Kodama', 'assistant', 'active', { updatedAt: at(5 * 60_000) }),
  agent(ids.research, 'research', 'research', 'active', {
    desiredVersion: 2,
    appliedVersion: 1,
    pending: true,
  }),
  agent(ids.writer, 'writer', 'writer', 'paused', { updatedAt: at(26 * H) }),
  agent(ids.clipper, 'clipper', undefined, 'archived', { updatedAt: at(9 * DAY) }),
  agent(ids.mailer, 'old-bot', 'old-bot', 'deleting', {
    updatedAt: at(3 * DAY),
    purgeAfter: at(-4 * DAY),
  }),
  agent(ids.memory, 'Memory agent', undefined, 'active', {
    kind: 'dedicated',
    desiredVersion: 1,
    appliedVersion: 1,
  }),
]

const settings: AgentSettings = {
  schemaVersion: 1,
  model: { provider: 'openai', modelId: 'gpt-6-luna' },
  systemPrompt: 'You are Kodama, a careful research assistant.',
  thinkingLevel: 'medium',
  tools: ['web_search', 'web_fetch', 'contact_agent', 'create_agent'],
  sharedSpaces: ['global'],
  memoryPolicy: { extract: true, remember: true },
  toolPolicy: { web_fetch: 'ask' },
}

/** An agent's versions, newest first, as `configHistory` returns them. */
export const history: ConfigVersion[] = [
  { version: 3, settings, source: 'operator', comment: 'web_fetch を確認に', createdAt: at(2 * H) },
  {
    version: 2,
    settings: { ...settings, toolPolicy: {} },
    source: 'system',
    createdAt: at(3 * DAY),
  },
  {
    version: 1,
    settings: { ...settings, tools: ['web_search', 'web_fetch'], toolPolicy: {} },
    source: 'system',
    comment: 'create',
    createdAt: at(40 * DAY),
  },
]

function credential(
  credentialId: string,
  kind: CredentialMetadata['kind'],
  status: CredentialMetadata['status'],
  last4: string,
  ago: number,
  change: Partial<CredentialMetadata> = {},
): CredentialMetadata {
  return {
    credentialId,
    kind,
    provider: 'openai',
    status,
    revision: 1,
    fingerprint: credentialId.slice(-8),
    last4,
    createdAt: at(ago),
    lastUsedAt: status === 'active' ? at(3 * H) : null,
    expiresAt: null,
    lastRefreshedAt: null,
    refreshFailures: 0,
    lastRefreshFailureAt: null,
    lastRefreshFailureCategory: null,
    ...change,
  }
}

/** Every registered credential, as `listCredentials` returns them. */
export const credentialRows: CredentialMetadata[] = [
  credential(credentialIds.openai, 'oauth_subscription', 'active', '', 20 * DAY, {
    lastRefreshedAt: at(2 * H),
    expiresAt: at(-6 * H),
  }),
  credential(credentialIds.anthropic, 'api_key', 'active', '9f3c', 12 * DAY, {
    provider: 'anthropic',
    lastUsedAt: null,
  }),
  credential(credentialIds.xai, 'api_key', 'active', '77d0', 5 * DAY, { provider: 'xai' }),
  credential(credentialIds.replaced, 'api_key', 'revoked', '0b6e', 90 * DAY),
]

/** The credentials after the openai login stopped refreshing. */
export const reauthCredentialRows: CredentialMetadata[] = credentialRows.map((row) =>
  row.credentialId === credentialIds.openai
    ? {
        ...row,
        status: 'needs_reauth',
        lastUsedAt: at(2 * DAY),
        refreshFailures: 3,
        lastRefreshFailureAt: at(6 * H),
        lastRefreshFailureCategory: 'rejected',
      }
    : row,
)

/** The agents whose model uses each credential's provider, as `credentialCoverage` returns it. */
export function coverageOf(credentialId: string): CredentialCoverage {
  const found = scenario.credentials.find((row) => row.credentialId === credentialId)
  if (!found) throw new Error(`No mock credential ${credentialId}`)
  const agents =
    found.status === 'revoked'
      ? []
      : found.provider === 'openai'
        ? [ids.kodama, ids.research, ids.writer]
        : found.provider === 'xai'
          ? [ids.clipper]
          : []
  return { credential: found, agents }
}

function totals(attempts: number, tokens: number, payAsYouGo: number): UsageTotals {
  return {
    attempts,
    input: Math.round(tokens * 0.7),
    output: Math.round(tokens * 0.3),
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: tokens,
    reasoning: 0,
    cacheWrite1h: 0,
    reasoningReported: 0,
    cacheWrite1hReported: 0,
    payAsYouGoCatalogCostUsd: payAsYouGo,
    subscriptionApiEquivalentUsd: payAsYouGo === 0 ? tokens / 400_000 : 0,
    unattributedCatalogCostUsd: 0,
  }
}

const zero = totals(0, 0, 0)

/** One page of daily usage, as `usage` returns it. */
export function usagePage(incomplete: boolean): UsageReport {
  return {
    groups: [
      ['2026-11-24', 42, 180_000, 0],
      ['2026-11-23', 31, 122_400, 0.84],
      ['2026-11-22', 8, 20_000, 0.12],
    ].map(([day, attempts, tokens, cost]) => ({
      key: JSON.stringify([day]),
      attempts: Number(attempts),
      failed: day === '2026-11-23' ? 2 : 0,
      rateLimited: 0,
      unknown: 0,
      notApplicable: 0,
      reported: totals(Number(attempts), Number(tokens), Number(cost)),
      partial: zero,
    })),
    nextCursor: null,
    freshness: {
      sources: 4,
      pendingSources: incomplete ? 1 : 0,
      oldestCheckedAt: at(incomplete ? 30 * H : 2 * H),
      checkedAt: at(5 * 60_000),
      incomplete,
    },
  }
}

/** The newest audit rows, as `audit` returns them. */
export const auditPage: AuditPage = {
  entries: [
    {
      seq: 41,
      opId: 'config.update:1',
      at: at(2 * H),
      source: 'operator',
      action: 'config.update',
      targetKind: 'agent',
      targetId: ids.kodama,
      detail: { version: 3, comment: 'web_fetch を確認に' },
    },
    {
      seq: 40,
      opId: 'agent.create:chat-1',
      at: at(26 * H),
      source: 'system',
      action: 'agent.create',
      targetKind: 'agent',
      targetId: ids.research,
      detail: { displayName: 'research', slug: 'research', createdBy: ids.kodama },
    },
    {
      seq: 39,
      opId: 'agent.pause:1',
      at: at(27 * H),
      source: 'operator',
      action: 'agent.pause',
      targetKind: 'agent',
      targetId: ids.writer,
      detail: {},
    },
    {
      seq: 38,
      opId: `credential.put:${credentialIds.anthropic}`,
      at: at(12 * DAY),
      source: 'operator',
      action: 'credential.put',
      targetKind: 'system',
      targetId: credentialIds.anthropic,
      detail: { provider: 'anthropic', kind: 'api_key', fingerprint: '…9f3c' },
    },
  ],
  nextCursor: 38,
}

/** The latest consistency run, as `consistencyReport` returns it. */
export const consistencyReport: ConsistencyReport = {
  startedAt: at(7 * H),
  finishedAt: at(7 * H - 40_000),
  complete: true,
  failed: [],
  counts: {
    credential_status: 1,
    coverage: 0,
    stuck_purge: 0,
    orphan_memory: 0,
    version_drift: 1,
  },
  findings: [
    {
      check: 'credential_status',
      agentId: ids.writer,
      credentialId: credentialIds.openai,
      detail: 'openai credential is needs_reauth',
      facts: { provider: 'openai', credentialStatus: 'needs_reauth' },
      action: 'reported',
    },
    {
      check: 'version_drift',
      agentId: ids.research,
      detail: 'applied 1 of 2; after re-push 2',
      facts: {
        appliedVersion: 1,
        currentVersion: 2,
        repush: { state: 'applied', appliedVersion: 2 },
      },
      action: 'repushed',
    },
  ],
}

/** MCP mock IDs for Storybook screens and interaction tests. */
export const mcpIds = {
  linearServer: '019abf00-0000-7000-8000-000000000101',
  githubServer: '019abf00-0000-7000-8000-000000000102',
  linearCredential: '019abf00-0000-7000-8000-000000000201',
  searchIssuesTool: '019abf00-0000-7000-8000-000000000301',
  getIssueTool: '019abf00-0000-7000-8000-000000000302',
  rejectedWebhookTool: '019abf00-0000-7000-8000-000000000303',
  completedTx: '019abf00-0000-7000-8000-000000000401',
  chatRequest: '019abf00-0000-7000-8000-000000000501',
} as const

export const mcpClientDocument: McpClientDocument = {
  client_id: 'https://kodama.ishayato.net/oauth/mcp-client.json',
  client_name: 'Kodama',
  redirect_uris: ['https://kodama.ishayato.net/auth/mcp/callback'],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
}

export const LINEAR_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAABwklEQVR42u2bSW7DMAxFZULXSY/U7JvzpPv2SM2B0pUAwfAgSpxlrgLDDvSozy/RQ0pXzB1Lz0WfX39vizC/3x8LWwKsQo8mAyLCY8a8RAPHqgGiw5+xQHT4MyZIkwfMMPtHbDAL/B7jVQIRoX6eN3wCrMt/D2p9vAW+Zl08JGANdX+8mmDLeUebo+xRzhiJT+kBmESBd4DeEiiRI8K3gJtWgBS8SQX0wmPBQ5lgL7w5BWBnfwTcnAI04EkTMGJcWvDkJVBAKAfIBU6qAInZ50pqtl73XODqJmgBnkQBe63qCLwEuEoJWJl1lRKwCC+iAG2XV1WAdXjWBHiAZykBzKZIG55EAb0QFuDD3A9QTUBPH2Bl9oc8QPrWFVe3Cd7gy2+qhyMgBUIFT11G5k2QE34oARJGRvkMUL0brGGOkifdKmeN2bG0dLKuAlSD5iw3tlWgnHN/vIa2y9xew+IBW4Oujx0pSHqXmCXgLW+FST3AEhg6Aa3v10uszdxRs0KPxM9qfIp2uE6EV/iUNj6YiP6+8LrU4eyEyPAuukEVD4iogj0mwF4QCX7TBLfCqzG2TCJQ/ZFH+GYFeFFE5BXsCq74B83Y6EcLpqvqAAAAAElFTkSuQmCC'

export const mcpServerRows: McpServer[] = [
  {
    serverId: mcpIds.linearServer,
    shortId: 'linear01',
    name: 'Linear',
    endpoint: 'https://mcp.linear.app/mcp',
    enabled: true,
    syncEnabled: true,
    syncToolIdsJson: JSON.stringify([mcpIds.searchIssuesTool]),
    syncReadOnly: true,
    revision: 2,
    catalogDigest: 'a'.repeat(64),
    catalogVersion: 2,
    inspectedAt: at(1 * H),
    inspectionError: null,
    stale: false,
    iconDataUrl: LINEAR_ICON_DATA_URL,
    createdAt: at(10 * DAY),
    updatedAt: at(1 * H),
  },
  {
    serverId: mcpIds.githubServer,
    shortId: 'github01',
    name: 'GitHub',
    endpoint: 'https://mcp.github.com/mcp',
    enabled: false,
    syncEnabled: false,
    syncToolIdsJson: null,
    syncReadOnly: true,
    revision: 1,
    catalogDigest: null,
    catalogVersion: 0,
    inspectedAt: null,
    inspectionError: 'mcp_auth_required',
    stale: false,
    iconDataUrl: null,
    createdAt: at(2 * DAY),
    updatedAt: at(2 * H),
  },
]

export const mcpServerSummaries: Record<string, McpServerSummary> = {
  [mcpIds.linearServer]: {
    authStatus: 'connected',
    activeToolCount: 1,
    totalToolCount: 2,
  },
  [mcpIds.githubServer]: {
    authStatus: 'unconnected',
    activeToolCount: 0,
    totalToolCount: 0,
  },
}

export interface McpServerDetailData {
  server: McpServer
  tools: McpTool[]
  credentials: McpServerCredential[]
  transactions: McpOAuthTransaction[]
  assignments: McpAgentAssignmentSummary[]
  enabledToolIds: string[]
  readOnly: boolean
}

const linearDetail: McpServerDetailData = {
  server: mcpServerRows[0] ?? {
    serverId: mcpIds.linearServer,
    shortId: 'linear01',
    name: 'Linear',
    endpoint: 'https://mcp.linear.app/mcp',
    enabled: true,
    syncEnabled: true,
    syncToolIdsJson: JSON.stringify([mcpIds.searchIssuesTool]),
    syncReadOnly: true,
    revision: 2,
    catalogDigest: 'a'.repeat(64),
    catalogVersion: 2,
    inspectedAt: at(1 * H),
    inspectionError: null,
    stale: false,
    iconDataUrl: LINEAR_ICON_DATA_URL,
    createdAt: at(10 * DAY),
    updatedAt: at(1 * H),
  },
  tools: [
    {
      toolId: mcpIds.searchIssuesTool,
      serverId: mcpIds.linearServer,
      remoteName: 'search_issues',
      modelName: 'mcp_linear01_search01',
      serverRevision: 2,
      digest: 'b'.repeat(64),
      definitionJson: JSON.stringify({
        name: 'search_issues',
        description: 'Search Linear issues by keyword, team, or assignee.',
        inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
      }),
      rejection: null,
      present: true,
    },
    {
      toolId: mcpIds.getIssueTool,
      serverId: mcpIds.linearServer,
      remoteName: 'get_issue',
      modelName: 'mcp_linear01_getiss02',
      serverRevision: 2,
      digest: 'c'.repeat(64),
      definitionJson: JSON.stringify({
        name: 'get_issue',
        description: 'Read issue body and latest comments by ID.',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
      }),
      rejection: null,
      present: true,
    },
    {
      toolId: mcpIds.rejectedWebhookTool,
      serverId: mcpIds.linearServer,
      remoteName: 'raw_webhook',
      modelName: 'mcp_linear01_webhk03',
      serverRevision: 2,
      digest: 'd'.repeat(64),
      definitionJson: JSON.stringify({
        name: 'raw_webhook',
        description: 'Rejected due to unsupported JSON Schema keywords.',
        inputSchema: { type: 'object' },
      }),
      rejection: 'unsupported_definition',
      present: true,
    },
  ],
  credentials: [
    {
      credentialId: mcpIds.linearCredential,
      kind: 'mcp_oauth',
      status: 'active',
      expiresAt: at(-24 * H),
      authState: null,
      revision: 3,
      expiryKnown: true,
    },
  ],
  transactions: [
    {
      transactionId: mcpIds.completedTx,
      status: 'completed',
      expiresAt: at(2 * H),
    },
  ],
  assignments: [
    {
      agentId: ids.kodama,
      displayName: 'Kodama',
      status: 'active',
      credentialId: mcpIds.linearCredential,
      readOnly: true,
      toolIds: [mcpIds.searchIssuesTool],
      modelNames: ['mcp_linear01_search01'],
    },
  ],
  enabledToolIds: [mcpIds.searchIssuesTool],
  readOnly: true,
}

const githubDetail: McpServerDetailData = {
  server: mcpServerRows[1] ?? {
    serverId: mcpIds.githubServer,
    shortId: 'github01',
    name: 'GitHub',
    endpoint: 'https://mcp.github.com/mcp',
    enabled: false,
    syncEnabled: false,
    syncToolIdsJson: null,
    syncReadOnly: true,
    revision: 1,
    catalogDigest: null,
    catalogVersion: 0,
    inspectedAt: null,
    inspectionError: 'mcp_auth_required',
    stale: false,
    iconDataUrl: null,
    createdAt: at(2 * DAY),
    updatedAt: at(2 * H),
  },
  tools: [],
  credentials: [],
  transactions: [],
  assignments: [],
  enabledToolIds: [],
  readOnly: true,
}

export const mcpServerDetails: Record<string, McpServerDetailData> = {
  [mcpIds.linearServer]: linearDetail,
  [mcpIds.githubServer]: githubDetail,
}

/** The reads the dialog makes, by the remote function's name. */
export type SettingsRead =
  | 'adminAgents'
  | 'agentConfig'
  | 'configHistoryPage'
  | 'credentials'
  | 'credentialCoverage'
  | 'mcpCatalog'
  | 'mcpServerDetail'
  | 'usage'
  | 'audit'
  | 'consistency'

/** What the mock reads answer with in the current story. */
export interface SettingsScenario {
  agents: AgentSummary[]
  credentials: CredentialMetadata[]
  mcpServers: McpServer[]
  mcpSummaries: Record<string, McpServerSummary>
  mcpClientMetadata: McpClientDocument | null
  mcpDetails: Record<string, McpServerDetailData>
  /** Usage pages report that some agents are not counted yet. */
  usageIncomplete: boolean
  audit: AuditPage
  /** `null` when no run has finished yet, as the server answers. */
  consistency: ConsistencyReport | null
  /** Reads that fail with the server's message. */
  failing: SettingsRead[]
}

const initial: SettingsScenario = {
  agents: agentRows,
  credentials: credentialRows,
  mcpServers: mcpServerRows,
  mcpSummaries: mcpServerSummaries,
  mcpClientMetadata: mcpClientDocument,
  mcpDetails: mcpServerDetails,
  usageIncomplete: false,
  audit: auditPage,
  consistency: consistencyReport,
  failing: [],
}

/** The scenario the mock reads answer with; a story sets it with {@link useSettings}. */
export const scenario: SettingsScenario = { ...initial }

/** Answer the reads with the default data, changed by `change`, for the next story. */
export function useSettings(change: Partial<SettingsScenario> = {}): void {
  Object.assign(scenario, initial, change)
}

/**
 * What a remote command throws when `AgentService` refused it: SvelteKit's `HttpError` shape with
 * a 400, so the page knows nothing was stored. A plain `Error` stands for a lost answer instead.
 */
export function refusal(message: string): { status: 400; body: { message: string } } {
  return { status: 400, body: { message } }
}
