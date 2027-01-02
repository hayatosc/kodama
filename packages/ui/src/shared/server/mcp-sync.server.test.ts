import {
  McpManageStatusSchema,
  McpSyncResultSchema,
  type ConfigVersion,
  type McpAuthRequest,
  type McpAuthResponse,
  type McpManageRequest,
  type McpManageResponse,
} from '@kodama/agents/protocol'
import * as v from 'valibot'
import { describe, expect, it, vi } from 'vite-plus/test'
import { summarizeMcpServer, syncMcpServerToAgents, type McpSyncRpc } from './mcp-sync.server.js'

const SERVER_ID = '019abf00-0000-7000-8000-000000000010'
const CRED_ID = '019abf00-0000-7000-8000-000000000020'
const TOOL_1 = '019abf00-0000-7000-8000-000000000041'
const TOOL_2 = '019abf00-0000-7000-8000-000000000042'
const TOOL_BAD = '019abf00-0000-7000-8000-000000000043'
const DIGEST = 'a'.repeat(64)

function serverRow(
  enabled: boolean,
  overrides: {
    syncEnabled?: boolean
    syncToolIdsJson?: string | null
    syncReadOnly?: boolean
  } = {},
) {
  return {
    serverId: SERVER_ID,
    shortId: 'linear01',
    name: 'Linear',
    endpoint: 'https://mcp.linear.app/mcp',
    enabled,
    syncEnabled: overrides.syncEnabled ?? enabled,
    syncToolIdsJson: overrides.syncToolIdsJson ?? null,
    syncReadOnly: overrides.syncReadOnly ?? true,
    revision: 1,
    catalogDigest: DIGEST,
    catalogVersion: 1,
    inspectedAt: 1_700_000_000_000,
    inspectionError: null,
    stale: false,
    iconDataUrl: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  }
}

const tools = [
  {
    toolId: TOOL_1,
    serverId: SERVER_ID,
    remoteName: 'search_issues',
    modelName: 'mcp_linear01_search01',
    serverRevision: 1,
    digest: '1'.repeat(64),
    definitionJson: JSON.stringify({ name: 'search_issues' }),
    rejection: null,
    present: true,
  },
  {
    toolId: TOOL_2,
    serverId: SERVER_ID,
    remoteName: 'get_issue',
    modelName: 'mcp_linear01_getiss02',
    serverRevision: 1,
    digest: '2'.repeat(64),
    definitionJson: JSON.stringify({ name: 'get_issue' }),
    rejection: null,
    present: true,
  },
  {
    toolId: TOOL_BAD,
    serverId: SERVER_ID,
    remoteName: 'raw_webhook',
    modelName: 'mcp_linear01_webhk03',
    serverRevision: 1,
    digest: '3'.repeat(64),
    definitionJson: JSON.stringify({ name: 'raw_webhook' }),
    rejection: 'unsupported_definition',
    present: true,
  },
]

function mockConfig(
  mcp: {
    toolId: string
    modelName: string
    digest: string
    serverId: string
    serverRevision: number
    credentialId: string
    readOnly?: boolean
  }[] = [],
): ConfigVersion {
  return {
    version: 1,
    source: 'operator',
    createdAt: 1_700_000_000_000,
    settings: {
      schemaVersion: 1,
      systemPrompt: 'sys',
      model: { provider: 'openai', modelId: 'gpt-6-luna' },
      thinkingLevel: 'medium',
      sharedSpaces: ['global'],
      memoryPolicy: { extract: true, remember: true },
      tools: mcp.map((entry) => entry.modelName),
      mcp,
    },
  }
}

function createMockRpc(syncResponse?: {
  enabled?: boolean
  syncEnabled?: boolean
  syncToolIdsJson?: string | null
  syncReadOnly?: boolean
  enabledToolIds?: string[]
  committedAgents?: number
  appliedAgents?: number
  pendingAgents?: number
  failedAgents?: number
  assignedAgents?: number
  readOnly?: boolean
}) {
  const mcpManage = vi.fn(async (input: McpManageRequest): Promise<McpManageResponse> => {
    switch (input.operation) {
      case 'sync': {
        const enabled = syncResponse?.enabled ?? true
        return v.parse(McpSyncResultSchema, {
          server: serverRow(enabled, {
            syncEnabled: syncResponse?.syncEnabled ?? true,
            syncToolIdsJson: syncResponse?.syncToolIdsJson ?? null,
            syncReadOnly: syncResponse?.syncReadOnly ?? true,
          }),
          tools,
          enabledToolIds: syncResponse?.enabledToolIds ?? [TOOL_1, TOOL_2],
          committedAgents: syncResponse?.committedAgents ?? 2,
          appliedAgents: syncResponse?.appliedAgents ?? 2,
          pendingAgents: syncResponse?.pendingAgents ?? 0,
          failedAgents: syncResponse?.failedAgents ?? 0,
          assignedAgents: syncResponse?.assignedAgents ?? 2,
          readOnly: syncResponse?.readOnly ?? true,
        })
      }
      case 'status':
        return v.parse(McpManageStatusSchema, { server: serverRow(true), tools })
      default:
        throw new Error('Unexpected MCP operation')
    }
  })
  const mcpAuth = vi.fn(async (_input: McpAuthRequest): Promise<McpAuthResponse> => ({
    credentials: [
      {
        credentialId: CRED_ID,
        kind: 'mcp_oauth' as const,
        status: 'active' as const,
        expiresAt: null,
        authState: null,
        revision: 1,
        expiryKnown: false,
      },
    ],
    transactions: [],
  }))
  const rpc: McpSyncRpc = { mcpManage, mcpAuth }
  return { rpc, mcpManage }
}

describe('syncMcpServerToAgents', () => {
  it('forwards durable sync options to agents RPC and validates the response', async () => {
    const { rpc, mcpManage } = createMockRpc({
      enabled: true,
      syncEnabled: true,
      syncToolIdsJson: null,
      syncReadOnly: true,
      enabledToolIds: [TOOL_1, TOOL_2],
      committedAgents: 2,
      appliedAgents: 2,
      pendingAgents: 0,
      failedAgents: 0,
      assignedAgents: 2,
      readOnly: true,
    })

    const result = await syncMcpServerToAgents(rpc, {
      serverId: SERVER_ID,
      credentialId: CRED_ID,
      discover: true,
      optIn: true,
    })
    expect(mcpManage).toHaveBeenCalledWith({
      operation: 'sync',
      serverId: SERVER_ID,
      credentialId: CRED_ID,
      discover: true,
      optIn: true,
    })
    expect(result.server.enabled).toBe(true)
    expect(result.server.syncEnabled).toBe(true)
    expect(result.enabledToolIds).toEqual([TOOL_1, TOOL_2])
    expect(result.committedAgents).toBe(2)
    expect(result.appliedAgents).toBe(2)
    expect(result.pendingAgents).toBe(0)
    expect(result.failedAgents).toBe(0)
    expect(result.assignedAgents).toBe(2)
    expect(result.readOnly).toBe(true)
  })

  it('forwards explicit empty toolIds unassign and partial failure counts accurately', async () => {
    const { rpc, mcpManage } = createMockRpc({
      enabled: false,
      syncEnabled: true,
      syncToolIdsJson: '[]',
      syncReadOnly: false,
      enabledToolIds: [],
      committedAgents: 1,
      appliedAgents: 0,
      pendingAgents: 1,
      failedAgents: 1,
      assignedAgents: 0,
      readOnly: false,
    })

    const result = await syncMcpServerToAgents(rpc, {
      serverId: SERVER_ID,
      discover: false,
      toolIds: [],
      readOnly: false,
    })
    expect(mcpManage).toHaveBeenCalledWith({
      operation: 'sync',
      serverId: SERVER_ID,
      discover: false,
      toolIds: [],
      readOnly: false,
    })
    expect(result.server.enabled).toBe(false)
    expect(result.server.syncToolIdsJson).toBe('[]')
    expect(result.enabledToolIds).toEqual([])
    expect(result.committedAgents).toBe(1)
    expect(result.appliedAgents).toBe(0)
    expect(result.pendingAgents).toBe(1)
    expect(result.failedAgents).toBe(1)
    expect(result.assignedAgents).toBe(0)
    expect(result.readOnly).toBe(false)
  })

  it('forwards transactionId when provided for retry sync', async () => {
    const { rpc, mcpManage } = createMockRpc()
    const txId = '019abf00-0000-7000-8000-000000000099'
    await syncMcpServerToAgents(rpc, {
      serverId: SERVER_ID,
      transactionId: txId,
      discover: true,
      optIn: true,
    })
    expect(mcpManage).toHaveBeenCalledWith({
      operation: 'sync',
      serverId: SERVER_ID,
      transactionId: txId,
      discover: true,
      optIn: true,
    })
  })
})

describe('summarizeMcpServer', () => {
  it('computes auth status and counts only present matching-revision digest-pinned assignments', async () => {
    const { rpc } = createMockRpc()
    const summary = await summarizeMcpServer(rpc, SERVER_ID, [
      mockConfig([
        {
          toolId: TOOL_2,
          modelName: 'mcp_linear01_getiss02',
          digest: '2'.repeat(64),
          serverId: SERVER_ID,
          serverRevision: 1,
          credentialId: CRED_ID,
        },
        {
          toolId: TOOL_1,
          modelName: 'mcp_linear01_search01',
          digest: 'f'.repeat(64),
          serverId: SERVER_ID,
          serverRevision: 1,
          credentialId: CRED_ID,
        },
        {
          toolId: TOOL_BAD,
          modelName: 'mcp_linear01_webhk03',
          digest: '3'.repeat(64),
          serverId: SERVER_ID,
          serverRevision: 1,
          credentialId: CRED_ID,
        },
      ]),
      mockConfig([
        {
          toolId: TOOL_2,
          modelName: 'mcp_linear01_getiss02',
          digest: '2'.repeat(64),
          serverId: SERVER_ID,
          serverRevision: 99,
          credentialId: CRED_ID,
        },
      ]),
    ])
    expect(summary).toEqual({
      authStatus: 'connected',
      activeToolCount: 1,
      totalToolCount: 2,
    })
  })

  it('ignores assignments whose model name is not enabled in settings.tools', async () => {
    const { rpc } = createMockRpc()
    const config = mockConfig([
      {
        toolId: TOOL_2,
        modelName: 'mcp_linear01_getiss02',
        digest: '2'.repeat(64),
        serverId: SERVER_ID,
        serverRevision: 1,
        credentialId: CRED_ID,
      },
    ])
    config.settings.tools = []
    const summary = await summarizeMcpServer(rpc, SERVER_ID, [config])
    expect(summary.activeToolCount).toBe(0)
  })
})
