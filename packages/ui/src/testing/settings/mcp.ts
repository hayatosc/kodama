import { ids } from '../workspace.js'
import { at, DAY, H } from './common.js'
import type {
  McpAgentAssignmentSummary,
  McpClientDocument,
  McpOAuthTransaction,
  McpServer,
  McpServerCredential,
  McpServerSummary,
  McpTool,
} from '#shared/lib/mcp.js'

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
    syncReadOnly: false,
    syncCredentialId: mcpIds.linearCredential,
    syncVersion: 1,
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
    syncCredentialId: null,
    syncVersion: 0,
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
    syncReadOnly: false,
    syncCredentialId: mcpIds.linearCredential,
    syncVersion: 1,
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
      readOnly: false,
      toolIds: [mcpIds.searchIssuesTool],
      modelNames: ['mcp_linear01_search01'],
    },
  ],
  enabledToolIds: [mcpIds.searchIssuesTool],
  readOnly: false,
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
    syncCredentialId: null,
    syncVersion: 0,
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
