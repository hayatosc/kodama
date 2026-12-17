import { describe, expect, it, vi } from 'vite-plus/test'
import {
  summarizeMcpServer,
  syncAllEnabledMcpServersToAgent,
  syncMcpServerToAgents,
  type McpSyncRpc,
} from './mcp-sync.server.js'
import type { AgentSummary, ConfigVersion, McpToolSelection } from '@kodama/agents/protocol'

const SERVER_ID = '019abf00-0000-7000-8000-000000000010'
const CRED_ID = '019abf00-0000-7000-8000-000000000020'
const AGENT_A = '019abf00-0000-7000-8000-000000000031'
const AGENT_B = '019abf00-0000-7000-8000-000000000032'
const TOOL_1 = '019abf00-0000-7000-8000-000000000041'
const TOOL_2 = '019abf00-0000-7000-8000-000000000042'
const TOOL_BAD = '019abf00-0000-7000-8000-000000000043'
const DIGEST = 'a'.repeat(64)

function serverRow(enabled: boolean) {
  return {
    serverId: SERVER_ID,
    shortId: 'linear01',
    name: 'Linear',
    endpoint: 'https://mcp.linear.app/mcp',
    enabled,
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

function mockAgent(agentId: string, status: AgentSummary['status'] = 'active'): AgentSummary {
  return {
    agentId,
    displayName: agentId === AGENT_A ? 'Kodama' : 'Research',
    kind: 'working',
    status,
    desiredVersion: 1,
    appliedVersion: 1,
    pending: false,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  }
}

function mockConfig(_agentId: string, mcp: McpToolSelection[] = []): ConfigVersion {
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
      tools: [],
      mcp,
    },
  }
}

function createMockRpc(configsByAgent: Record<string, ConfigVersion>) {
  const mcpManage = vi.fn(async (input: unknown) => {
    if (!input || typeof input !== 'object' || !('operation' in input)) throw new Error('bad')
    switch (input.operation) {
      case 'list':
        return [serverRow(true)]
      case 'status':
        return { server: serverRow(enabled), tools }
      case 'discover':
        return {
          serverId: SERVER_ID,
          catalogDigest: DIGEST,
          inspectedAt: 1_700_000_000_000,
          iconDataUrl: null,
          tools,
        }
      case 'update':
        enabled = true
        return serverRow(true)
      case 'assign':
        return { agentId: AGENT_A, version: 2, apply: { state: 'applied', appliedVersion: 2 } }
      case 'unassign':
        return { agentId: AGENT_A, version: 3, apply: { state: 'applied', appliedVersion: 3 } }
      default:
        return {}
    }
  })
  let enabled = false
  const mcpAuth = vi.fn(async () => ({
    credentials: [
      {
        credentialId: CRED_ID,
        kind: 'mcp_oauth',
        status: 'active',
        expiresAt: null,
        authState: null,
        revision: 1,
        expiryKnown: false,
      },
    ],
    transactions: [],
  }))
  const rpc: McpSyncRpc = {
    mcpManage,
    mcpAuth,
    listAgents: vi.fn(async () => [
      mockAgent(AGENT_A),
      mockAgent(AGENT_B),
      mockAgent('019abf00-0000-7000-8000-000000000039', 'paused'),
    ]),
    getConfig: vi.fn(async (agentId: string) => configsByAgent[agentId] ?? mockConfig(agentId)),
  }
  return {
    rpc,
    mcpManage,
    setEnabled: (next: boolean) => {
      enabled = next
    },
  }
}

describe('syncMcpServerToAgents', () => {
  it('discovers, auto-enables, and assigns all valid tools to every active working agent by default', async () => {
    const { rpc, mcpManage } = createMockRpc({
      [AGENT_A]: mockConfig(AGENT_A),
      [AGENT_B]: mockConfig(AGENT_B),
    })

    const result = await syncMcpServerToAgents(rpc, { serverId: SERVER_ID, discover: true })
    expect(result.server.enabled).toBe(true)
    expect(result.enabledToolIds).toEqual([TOOL_1, TOOL_2])
    expect(result.assignedAgents).toBe(2)
    expect(result.readOnly).toBe(true)

    expect(mcpManage).toHaveBeenCalledWith({
      operation: 'discover',
      serverId: SERVER_ID,
      credentialId: CRED_ID,
    })
    expect(mcpManage).toHaveBeenCalledWith({
      operation: 'update',
      serverId: SERVER_ID,
      enabled: true,
    })
    expect(mcpManage).toHaveBeenCalledWith({
      operation: 'assign',
      serverId: SERVER_ID,
      credentialId: CRED_ID,
      agentId: AGENT_A,
      toolIds: [TOOL_1, TOOL_2],
      catalogDigest: DIGEST,
      readOnly: true,
    })
    expect(mcpManage).toHaveBeenCalledWith({
      operation: 'assign',
      serverId: SERVER_ID,
      credentialId: CRED_ID,
      agentId: AGENT_B,
      toolIds: [TOOL_1, TOOL_2],
      catalogDigest: DIGEST,
      readOnly: true,
    })
  })

  it('unassigns from active agents when empty toolIds are explicitly submitted', async () => {
    const existingSelection = [
      {
        toolId: TOOL_1,
        modelName: 'mcp_linear01_search01',
        digest: '1'.repeat(64),
        serverId: SERVER_ID,
        serverRevision: 1,
        credentialId: CRED_ID,
      },
    ]
    const { rpc, mcpManage, setEnabled } = createMockRpc({
      [AGENT_A]: mockConfig(AGENT_A, existingSelection),
      [AGENT_B]: mockConfig(AGENT_B),
    })
    setEnabled(true)

    const result = await syncMcpServerToAgents(rpc, {
      serverId: SERVER_ID,
      discover: false,
      toolIds: [],
      readOnly: false,
    })
    expect(result.enabledToolIds).toEqual([])
    expect(result.assignedAgents).toBe(0)
    expect(mcpManage).toHaveBeenCalledWith({
      operation: 'unassign',
      serverId: SERVER_ID,
      agentId: AGENT_A,
    })
  })
})

describe('syncAllEnabledMcpServersToAgent & summarizeMcpServer', () => {
  it('syncs enabled MCP servers onto a newly active agent and computes catalog summary', async () => {
    const { rpc, mcpManage, setEnabled } = createMockRpc({
      [AGENT_A]: mockConfig(AGENT_A, [
        {
          toolId: TOOL_2,
          modelName: 'mcp_linear01_getiss02',
          digest: '2'.repeat(64),
          serverId: SERVER_ID,
          serverRevision: 1,
          credentialId: CRED_ID,
          readOnly: false,
        },
      ]),
    })
    setEnabled(true)

    await syncAllEnabledMcpServersToAgent(rpc, AGENT_B)
    expect(mcpManage).toHaveBeenCalledWith({
      operation: 'assign',
      serverId: SERVER_ID,
      credentialId: CRED_ID,
      agentId: AGENT_B,
      toolIds: [TOOL_2],
      catalogDigest: DIGEST,
      readOnly: false,
    })

    const summary = await summarizeMcpServer(rpc, SERVER_ID, [
      mockConfig(AGENT_A, [
        {
          toolId: TOOL_2,
          modelName: 'mcp_linear01_getiss02',
          digest: '2'.repeat(64),
          serverId: SERVER_ID,
          serverRevision: 1,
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
})
