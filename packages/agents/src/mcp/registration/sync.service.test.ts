/** Durable server-level MCP synchronization, lifecycle propagation, and chat/explicit boundaries. @module */
import { env } from 'cloudflare:workers'
import * as v from 'valibot'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { createAgentFromChat } from '../../agent/create-agent.service.ts'
import { defaultAgentSettings } from '../../control-plane/config.ts'
import { createAgentModels } from '../../control-plane/models.ts'
import { reconcileAgents } from '../../control-plane/workflows/reconcile.service.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import {
  agentService,
  desiredSettings,
  holdStatus,
  management,
  seedOnce,
} from '../../testing/management.ts'
import { MCP_PROTOCOL } from '../connection/transport.ts'
import { mcpServer } from './catalog.service.ts'
import { syncSyncedMcpServersToAgent } from './sync.service.ts'

beforeAll(seedOnce)

const ServerIdSchema = v.object({ serverId: v.string() })
const CredentialIdSchema = v.object({ credentialId: v.string() })
const StatusSchema = v.object({
  server: v.object({ catalogDigest: v.nullable(v.string()) }),
  tools: v.array(v.object({ toolId: v.string(), remoteName: v.string() })),
})
const ChatCreatedSchema = v.object({ agentId: v.string() })

const createdServerIds: string[] = []

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  while (createdServerIds.length > 0) {
    const serverId = createdServerIds.pop()
    if (!serverId) continue
    try {
      await agentService().mcpManage({ operation: 'update', serverId, enabled: false })
    } catch {
      // Ignore already-deleted or moved fixture server cleanup.
    }
  }
})

function stubMcpServer(definitions: { name: string; inputSchema: { type: 'object' } }[]) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, options) => {
    if (options?.method === 'DELETE') return new Response(null, { status: 204 })
    const body: unknown = JSON.parse(typeof options?.body === 'string' ? options.body : '{}')
    if (!body || typeof body !== 'object' || !('method' in body) || !('id' in body)) {
      return new Response(null, { status: 202 })
    }
    return Response.json({
      jsonrpc: '2.0',
      id: body.id,
      result:
        body.method === 'initialize'
          ? { protocolVersion: MCP_PROTOCOL, capabilities: { tools: {} } }
          : { tools: definitions },
    })
  })
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}

describe('durable MCP sync policy', () => {
  it('opts in on initial sync, preserves explicit disable, and persists explicit empty selection', async () => {
    stubMcpServer([
      { name: 'read_docs', inputSchema: { type: 'object' } },
      { name: 'write_docs', inputSchema: { type: 'object' } },
    ])
    const svc = agentService()
    const agentA = await svc.createAgent({ requestId: uuidv7(), displayName: 'Sync A' })
    const agentB = await svc.createAgent({ requestId: uuidv7(), displayName: 'Sync B' })
    const pausedAgent = await svc.createAgent({ requestId: uuidv7(), displayName: 'Sync Paused' })
    await svc.pauseAgent(pausedAgent.agentId)

    const server = v.parse(
      ServerIdSchema,
      await svc.mcpManage({
        operation: 'add',
        name: 'Docs',
        endpoint: `https://${uuidv7()}.example.com/mcp`,
      }),
    )
    createdServerIds.push(server.serverId)
    await svc.mcpManage({
      operation: 'bearer',
      serverId: server.serverId,
      secret: 'secret',
    })

    // Initial Web connection opts into durable policy and enables active agents read-only.
    const initial = await svc.mcpManage({
      operation: 'sync',
      serverId: server.serverId,
      discover: true,
      optIn: true,
    })
    expect(initial).toMatchObject({
      readOnly: true,
      failedAgents: 0,
    })
    const status = v.parse(
      StatusSchema,
      await svc.mcpManage({ operation: 'status', serverId: server.serverId }),
    )
    const readToolId = status.tools.find((t) => t.remoteName === 'read_docs')?.toolId
    const writeToolId = status.tools.find((t) => t.remoteName === 'write_docs')?.toolId
    if (!readToolId || !writeToolId) throw new Error('Expected two fixture tools')

    const settingsA1 = await desiredSettings(agentA.agentId)
    expect(
      settingsA1.mcp?.filter((m) => m.serverId === server.serverId).map((m) => m.toolId),
    ).toEqual([readToolId, writeToolId])

    // Operator explicitly disables the server. Refreshing discovery and updating tool selection
    // must keep it disabled while saving the narrowed selection and write-capable mode.
    await svc.mcpManage({ operation: 'update', serverId: server.serverId, enabled: false })
    await svc.mcpManage({ operation: 'sync', serverId: server.serverId, discover: true })
    expect((await mcpServer(management, server.serverId)).enabled).toBe(false)

    await svc.mcpManage({
      operation: 'sync',
      serverId: server.serverId,
      discover: false,
      toolIds: [writeToolId],
      readOnly: false,
    })
    const afterNarrow = await mcpServer(management, server.serverId)
    expect(afterNarrow.enabled).toBe(false)
    expect(afterNarrow.syncEnabled).toBe(true)
    expect(afterNarrow.syncToolIdsJson).toBe(JSON.stringify([writeToolId]))
    expect(afterNarrow.syncReadOnly).toBe(false)

    // Re-enabling fans the saved narrowed selection out to active agents (including resumed one).
    await svc.resumeAgent(pausedAgent.agentId)
    await svc.mcpManage({ operation: 'update', serverId: server.serverId, enabled: true })
    const resumedSettings = await desiredSettings(pausedAgent.agentId)
    const resumedMcp = resumedSettings.mcp?.filter((m) => m.serverId === server.serverId) ?? []
    expect(resumedMcp).toHaveLength(1)
    expect(resumedMcp[0]?.toolId).toBe(writeToolId)
    expect(resumedMcp[0]?.readOnly).toBe(false)

    // Explicit empty selection persists syncToolIdsJson = "[]", unassigns every active agent, and
    // stays empty on subsequent discover & agent lifecycle transitions.
    await svc.mcpManage({
      operation: 'sync',
      serverId: server.serverId,
      discover: false,
      toolIds: [],
      readOnly: false,
    })
    const clearedRow = await mcpServer(management, server.serverId)
    expect(clearedRow.syncEnabled).toBe(true)
    expect(clearedRow.syncToolIdsJson).toBe('[]')
    expect((await desiredSettings(agentA.agentId)).mcp ?? []).not.toContainEqual(
      expect.objectContaining({ serverId: server.serverId }),
    )
    expect((await desiredSettings(agentB.agentId)).mcp ?? []).not.toContainEqual(
      expect.objectContaining({ serverId: server.serverId }),
    )

    await svc.mcpManage({ operation: 'sync', serverId: server.serverId, discover: true })
    const afterRediscover = await desiredSettings(agentA.agentId)
    expect(afterRediscover.mcp ?? []).not.toContainEqual(
      expect.objectContaining({ serverId: server.serverId }),
    )

    // Endpoint change resets sync policy.
    await svc.mcpManage({
      operation: 'update',
      serverId: server.serverId,
      endpoint: `https://${uuidv7()}.example.com/v2`,
    })
    const moved = await mcpServer(management, server.serverId)
    expect(moved.syncEnabled).toBe(false)
    expect(moved.syncToolIdsJson).toBeNull()
  })

  it('syncs opted-in servers to chat-created, RPC-created, resumed, restored, and delayed-activation agents while leaving non-opted-in servers untouched', async () => {
    stubMcpServer([{ name: 'search', inputSchema: { type: 'object' } }])
    const svc = agentService()

    // Non-opted-in server (simulating chat discovery / CLI-only registration): enabled by discover,
    // manually assigned to one agent read-write, never auto-synced to new/other agents.
    const manual = v.parse(
      ServerIdSchema,
      await svc.mcpManage({
        operation: 'add',
        name: 'ChatOnly',
        endpoint: `https://${uuidv7()}.example.com/mcp`,
      }),
    )
    createdServerIds.push(manual.serverId)
    const manualBearer = v.parse(
      CredentialIdSchema,
      await svc.mcpManage({
        operation: 'bearer',
        serverId: manual.serverId,
        secret: 'secret',
      }),
    )
    await svc.mcpManage({ operation: 'discover', serverId: manual.serverId })
    const manualStatus = v.parse(
      StatusSchema,
      await svc.mcpManage({
        operation: 'status',
        serverId: manual.serverId,
      }),
    )
    const manualToolId = manualStatus.tools[0]?.toolId
    if (!manualToolId || !manualStatus.server.catalogDigest) throw new Error('Expected manual tool')

    // Opted-in server synced with readOnly: false.
    const opted = v.parse(
      ServerIdSchema,
      await svc.mcpManage({
        operation: 'add',
        name: 'OrgSynced',
        endpoint: `https://${uuidv7()}.example.com/mcp`,
      }),
    )
    createdServerIds.push(opted.serverId)
    await svc.mcpManage({ operation: 'bearer', serverId: opted.serverId, secret: 'secret' })
    await svc.mcpManage({
      operation: 'sync',
      serverId: opted.serverId,
      discover: true,
      optIn: true,
    })
    const optedStatus = v.parse(
      StatusSchema,
      await svc.mcpManage({
        operation: 'status',
        serverId: opted.serverId,
      }),
    )
    const optedToolId = optedStatus.tools[0]?.toolId
    if (!optedToolId) throw new Error('Expected opted tool')
    await svc.mcpManage({
      operation: 'sync',
      serverId: opted.serverId,
      discover: false,
      toolIds: [optedToolId],
      readOnly: false,
    })

    // 1. RPC createAgent receives OrgSynced, NOT ChatOnly.
    const rpcCreated = await svc.createAgent({ requestId: uuidv7(), displayName: 'RPC Agent' })
    const rpcMcp = (await desiredSettings(rpcCreated.agentId)).mcp ?? []
    expect(rpcMcp.filter((m) => m.serverId === opted.serverId)).toHaveLength(1)
    expect(rpcMcp.filter((m) => m.serverId === opted.serverId)[0]?.readOnly).toBe(false)
    expect(rpcMcp.filter((m) => m.serverId === manual.serverId)).toHaveLength(0)

    // 2. Assign ChatOnly explicitly to rpcCreated, pause+resume & archive+restore preserve it.
    await svc.mcpManage({
      operation: 'assign',
      serverId: manual.serverId,
      credentialId: manualBearer.credentialId,
      agentId: rpcCreated.agentId,
      toolIds: [manualToolId],
      catalogDigest: manualStatus.server.catalogDigest,
      readOnly: false,
    })
    await svc.pauseAgent(rpcCreated.agentId)
    await svc.resumeAgent(rpcCreated.agentId)
    const afterResume = (await desiredSettings(rpcCreated.agentId)).mcp ?? []
    expect(afterResume.filter((m) => m.serverId === manual.serverId)).toHaveLength(1)
    expect(afterResume.filter((m) => m.serverId === manual.serverId)[0]?.readOnly).toBe(false)

    await svc.archiveAgent(rpcCreated.agentId)
    await svc.restoreAgent(rpcCreated.agentId)
    const afterRestore = (await desiredSettings(rpcCreated.agentId)).mcp ?? []
    expect(afterRestore.filter((m) => m.serverId === opted.serverId)).toHaveLength(1)
    expect(afterRestore.filter((m) => m.serverId === manual.serverId)).toHaveLength(1)

    // 3. Chat-created agent receives OrgSynced immediately, NOT ChatOnly.
    const creatorSettings = defaultAgentSettings(env)
    const chatCreated = v.parse(
      ChatCreatedSchema,
      JSON.parse(
        await createAgentFromChat(
          { ...env, CLI_TOKEN: '' as const },
          rpcCreated.agentId,
          creatorSettings,
          { displayName: 'Chat Created Agent' },
          `task-${uuidv7()}`,
        ),
      ),
    )
    const chatMcp = (await desiredSettings(chatCreated.agentId)).mcp ?? []
    expect(chatMcp.filter((m) => m.serverId === opted.serverId)).toHaveLength(1)
    expect(chatMcp.filter((m) => m.serverId === manual.serverId)).toHaveLength(0)

    // 4. Delayed provisioning activation via reconcileAgents syncs OrgSynced once activated.
    const stuck = await svc.createAgent({ requestId: uuidv7(), displayName: 'Delayed Activation' })
    // Strip MCP and put back in provisioning to simulate an agent that returned before finish.
    await svc.mcpManage({ operation: 'unassign', serverId: opted.serverId, agentId: stuck.agentId })
    await holdStatus(stuck.agentId, 'provisioning')
    await reconcileAgents(
      {
        env,
        db: management,
        models: createAgentModels(),
        source: 'system',
        now: Date.now(),
      },
      async (activatedId) => {
        await syncSyncedMcpServersToAgent(
          {
            env,
            db: management,
            models: createAgentModels(),
            source: 'system',
            now: Date.now(),
          },
          env.CREDENTIAL_KEK_V1,
          activatedId,
        )
      },
    )
    const afterReconcile = (await desiredSettings(stuck.agentId)).mcp ?? []
    expect(afterReconcile.filter((m) => m.serverId === opted.serverId)).toHaveLength(1)
  })
})
