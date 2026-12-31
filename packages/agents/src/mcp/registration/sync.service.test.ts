/** Durable server-level MCP synchronization, lifecycle propagation, and chat/explicit boundaries. @module */
import { env } from 'cloudflare:workers'
import * as v from 'valibot'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { Agent } from '../../agent/agent.ts'
import { checkAgentFromChat, createAgentFromChat } from '../../agent/create-agent.service.ts'
import * as workflows from '../../control-plane/workflows/agents.service.ts'
import { defaultAgentSettings } from '../../control-plane/config.ts'
import { createAgentModels } from '../../control-plane/models.ts'
import { findAgentById } from '../../control-plane/registry.repository.ts'
import { inheritedReadAsks } from '../../control-plane/versions.repository.ts'
import { reconcileAgents } from '../../control-plane/workflows/reconcile.service.ts'
import { migrateSettingsPage } from '../../control-plane/workflows/settings-migration.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import {
  agentService,
  desiredSettings,
  holdStatus,
  management,
  newAgentId,
  seedOnce,
} from '../../testing/management.ts'
import { rpcRejection } from '../../testing/rpc.ts'
import {
  insertMcpOauthTransactionWithStatus,
  listMcpAssignmentsByAgentServer,
  updateAgentVersions,
} from '../../testing/test-db.repository.ts'
import { MCP_PROTOCOL } from '../connection/transport.ts'
import { guardMcpSelection, mcpServer } from './catalog.service.ts'
import { manageMcp } from './operations.service.ts'
import * as assignments from './servers.service.ts'
import * as fleet from './sync.service.ts'
import { syncSyncedMcpServersToAgent } from './sync.service.ts'

let seededAgents: ReadonlySet<string>

const activeAgentIds = async () =>
  (await agentService().listAgents({ kind: 'working', status: 'active' })).map(
    (agent) => agent.agentId,
  )

beforeAll(async () => {
  await seedOnce()
  seededAgents = new Set(await activeAgentIds())
})

const ServerIdSchema = v.object({ serverId: v.string() })
const CredentialIdSchema = v.object({ credentialId: v.string() })
const StatusSchema = v.object({
  server: v.object({ catalogDigest: v.nullable(v.string()) }),
  tools: v.array(v.object({ toolId: v.string(), remoteName: v.string() })),
})
const ChatCreatedSchema = v.object({
  agentId: v.string(),
  mcp: v.object({ planned: v.number(), attached: v.array(v.string()) }),
})

const createdServerIds: string[] = []

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const agentId of await activeAgentIds()) {
    if (!seededAgents.has(agentId)) await agentService().archiveAgent(agentId)
  }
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
          ? {
              protocolVersion: MCP_PROTOCOL,
              serverInfo: { name: 'fixture', version: '1' },
              capabilities: { tools: {} },
            }
          : { tools: definitions },
    })
  })
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}

describe('durable MCP sync policy', () => {
  it.each([true, false])(
    'only accepts read-only hints from a preset endpoint (preset: %s)',
    async (preset) => {
      const inputSchema = { type: 'object' as const }
      const definitions = [
        { name: 'get_file_contents', inputSchema, annotations: { readOnlyHint: true } },
        { name: 'update_file', inputSchema, annotations: { readOnlyHint: false } },
        { name: 'unknown', inputSchema },
        {
          name: 'conflict',
          inputSchema,
          annotations: { readOnlyHint: true, destructiveHint: true },
        },
      ]
      stubMcpServer(definitions)
      const svc = agentService()
      const agentId = await newAgentId()
      const endpoint = preset
        ? 'https://api.githubcopilot.com/mcp/'
        : `https://${uuidv7()}.example.com/mcp`
      const { serverId } = v.parse(
        ServerIdSchema,
        await svc.mcpManage({ operation: 'add', name: 'GitHub', endpoint }),
      )
      await svc.mcpManage({ operation: 'bearer', serverId, secret: 'fixture' })
      await svc.mcpManage({
        operation: 'sync',
        serverId,
        discover: true,
        optIn: true,
        readOnly: false,
      })
      const { tools } = v.parse(
        StatusSchema,
        await svc.mcpManage({ operation: 'status', serverId }),
      )
      expect(tools).toHaveLength(4)
      const settings = await desiredSettings(agentId)
      for (const tool of tools) {
        const selection = settings.mcp?.find((entry) => entry.toolId === tool.toolId)
        if (!selection) throw new Error('Missing fixture selection')
        const readOnly = preset && tool.remoteName === 'get_file_contents'
        expect(selection.readOnly !== false).toBe(readOnly)
        expect(settings.toolPolicy?.[selection.modelName]).toBe(readOnly ? undefined : 'auto')
      }
      const before = await findAgentById(management, agentId)
      await svc.mcpManage({ operation: 'sync', serverId, discover: false })
      expect((await findAgentById(management, agentId))?.currentVersion).toBe(
        before?.currentVersion,
      )
      await svc.mcpManage({
        operation: 'delete',
        serverId,
        expectedRevision: (await mcpServer(management, serverId)).revision,
      })
      await holdStatus(agentId, 'deleting')
    },
  )

  it.each(['deploy', 'restore', 'restore with a failed push', 'restore with a version conflict'])(
    'migrates only inherited read asks once on %s',
    async (trigger) => {
      const inputSchema = { type: 'object' as const }
      const definitions = ['get_file_contents', 'search_code', 'update_file'].map((name) => ({
        name,
        inputSchema,
        annotations: { readOnlyHint: name !== 'update_file' },
      }))
      stubMcpServer(definitions)
      const svc = agentService()
      const agentId = await newAgentId()
      const { serverId } = v.parse(
        ServerIdSchema,
        await svc.mcpManage({
          operation: 'add',
          name: 'GitHub',
          endpoint: 'https://api.githubcopilot.com/mcp/',
        }),
      )
      createdServerIds.push(serverId)
      expect((await mcpServer(management, serverId)).syncEnabled).toBe(false)
      const { credentialId } = v.parse(
        CredentialIdSchema,
        await svc.mcpManage({ operation: 'bearer', serverId, secret: 'fixture' }),
      )
      await svc.mcpManage({ operation: 'discover', serverId })
      await svc.mcpManage({ operation: 'update', serverId, enabled: true })
      const { server, tools } = v.parse(
        StatusSchema,
        await svc.mcpManage({ operation: 'status', serverId }),
      )
      if (!server.catalogDigest) throw new Error('Expected catalog digest')
      await svc.mcpManage({
        operation: 'assign',
        serverId,
        credentialId,
        agentId,
        catalogDigest: server.catalogDigest,
        toolIds: tools.map((tool) => tool.toolId),
        readOnly: false,
      })
      const { settings, version } = await svc.getConfig(agentId)
      const selected = settings.mcp?.filter((tool) => tool.serverId === serverId) ?? []
      const [inherited, explicit] = selected.filter((tool) => tool.readOnly !== false)
      const write = selected.find((tool) => tool.readOnly === false)
      if (!inherited || !explicit || !write) throw new Error('Missing selections')
      const legacy = {
        ...settings,
        mcp: settings.mcp?.map((tool) => ({ ...tool, readOnly: false })),
        toolPolicy: {
          ...settings.toolPolicy,
          [inherited.modelName]: 'ask' as const,
          [write.modelName]: 'ask' as const,
        },
      }
      await management
        .prepare(
          'UPDATE agent_config_versions SET settings_json = ? WHERE agent_id = ? AND version = ?',
        )
        .bind(JSON.stringify(legacy), agentId, version)
        .run()
      const toolPolicy = { ...legacy.toolPolicy, [explicit.modelName]: 'ask' as const }
      await svc.updateConfig(agentId, {
        requestId: uuidv7(),
        expectedVersion: version,
        settings: { ...settings, toolPolicy },
      })
      expect([...(await inheritedReadAsks(management, agentId, version + 1))]).toEqual([
        inherited.modelName,
      ])
      const call = {
        env,
        db: management,
        models: createAgentModels(),
        source: 'system' as const,
        now: Date.now(),
      }
      if (trigger !== 'deploy') await svc.archiveAgent(agentId)
      await migrateSettingsPage(call, '')
      if (trigger !== 'deploy') {
        expect((await svc.getAgent(agentId)).desiredVersion).toBe(version + 1)
        using sync = vi.spyOn(fleet, 'syncSyncedMcpServersToAgent')
        using push = vi.spyOn(Agent.prototype, 'applyConfig')
        using migrate = vi.spyOn(workflows, 'migrateConfigMetadata')
        const conflict = trigger === 'restore with a version conflict'
        const failedPush = trigger === 'restore with a failed push'
        if (failedPush) push.mockRejectedValueOnce(new Error('push lost'))
        if (conflict) migrate.mockRejectedValueOnce(new Error('version_conflict'))
        expect(await svc.restoreAgent(agentId)).toMatchObject({
          status: 'active',
          desiredVersion: version + (conflict ? 1 : 2),
          pending: failedPush,
        })
        expect(sync).toHaveBeenCalledOnce()
        if (conflict) await migrateSettingsPage(call, '')
      }
      const migrated = await svc.getConfig(agentId)
      await migrateSettingsPage(call, '')
      expect((await svc.getAgent(agentId)).appliedVersion).toBe(version + 2)
      expect(await svc.getConfig(agentId)).toEqual(migrated)
      expect(migrated.version).toBe(version + 2)
      expect(migrated.settings.toolPolicy?.[inherited.modelName]).toBeUndefined()
      expect(migrated.settings.toolPolicy?.[explicit.modelName]).toBe('ask')
      expect(migrated.settings.toolPolicy?.[write.modelName]).toBe('ask')
    },
  )

  it('discovers, selects and applies a catalog larger than 100 tools', async () => {
    const definitions = Array.from({ length: 159 }, (_, index) => ({
      name: `list_${index}`,
      inputSchema: { type: 'object' as const },
      outputSchema: { type: ['null', 'array'], items: { type: 'string' } },
    }))
    stubMcpServer(definitions)
    const svc = agentService()
    const agentId = await newAgentId()
    const { serverId } = v.parse(
      ServerIdSchema,
      await svc.mcpManage({
        operation: 'add',
        name: 'Large catalog',
        endpoint: `https://${uuidv7()}.example.com/mcp`,
      }),
    )
    createdServerIds.push(serverId)
    await svc.mcpManage({ operation: 'bearer', serverId, secret: 'fixture' })
    await svc.mcpManage({ operation: 'discover', serverId })
    const { tools } = v.parse(StatusSchema, await svc.mcpManage({ operation: 'status', serverId }))
    expect(tools).toHaveLength(159)
    const synced = await svc.mcpManage({
      operation: 'sync',
      serverId,
      discover: false,
      toolIds: tools.map(({ toolId }) => toolId),
    })
    expect(synced).toMatchObject({ failedAgents: 0, pendingAgents: 0 })
    const settings = await desiredSettings(agentId)
    const selected = settings.mcp?.filter((entry) => entry.serverId === serverId)
    expect(selected).toHaveLength(159)
    expect(selected?.every((entry) => settings.tools.includes(entry.modelName))).toBe(true)
  })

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

    const initial = await svc.mcpManage({
      operation: 'sync',
      serverId: server.serverId,
      discover: true,
      optIn: true,
    })
    expect(initial).toMatchObject({
      readOnly: false,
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

    // 3. A provisioning retry can recover only the approved selection.
    const creatorSettings = defaultAgentSettings(env)
    const chatEnv = { ...env, CLI_TOKEN: '' as const }
    const input = { displayName: 'Chat Created Agent' }
    const taskId = `task-${uuidv7()}`
    const plan = await checkAgentFromChat(
      chatEnv,
      rpcCreated.agentId,
      creatorSettings,
      input,
      taskId,
    )
    expect(plan.elevation).toBe(true)
    expect(plan.requestable).toBeUndefined()
    const holder = await desiredSettings(rpcCreated.agentId)
    const synced = holder.mcp?.find((tool) => tool.serverId === opted.serverId)
    if (!synced) throw new Error('Expected the synced tool')
    const requestableBy = async (settings: typeof holder) =>
      (await checkAgentFromChat(chatEnv, rpcCreated.agentId, settings, input, taskId)).requestable
    expect(await requestableBy(holder)).toEqual({ creates: 'agent', reserves: false })
    for (const stricter of [
      { toolPolicy: { ...holder.toolPolicy, [synced.modelName]: 'ask' as const } },
      { disabledMcpServerIds: [opted.serverId] },
      { tools: holder.tools.filter((name) => name !== synced.modelName) },
      { mcp: holder.mcp?.map(({ readOnly: _readOnly, ...tool }) => tool) },
      { mcp: holder.mcp?.map((tool) => ({ ...tool, credentialId: uuidv7() })) },
    ])
      expect(await requestableBy({ ...holder, ...stricter })).toBeUndefined()
    await expect(
      createAgentFromChat(chatEnv, rpcCreated.agentId, creatorSettings, input, taskId),
    ).rejects.toThrow('approval_required')
    using interrupted = vi.spyOn(fleet, 'syncSyncedMcpServersToAgent').mockResolvedValueOnce(false)
    const initial = v.parse(
      ChatCreatedSchema,
      JSON.parse(
        await createAgentFromChat(
          chatEnv,
          rpcCreated.agentId,
          creatorSettings,
          input,
          taskId,
          plan.binding,
        ),
      ),
    )
    expect(interrupted).toHaveBeenCalledOnce()
    expect(initial.mcp).toEqual({ planned: 1, attached: [] })
    const replay = async () =>
      v.parse(
        ChatCreatedSchema,
        JSON.parse(
          await createAgentFromChat(chatEnv, rpcCreated.agentId, creatorSettings, input, taskId),
        ),
      )
    const chatCreated = await replay()
    expect(chatCreated.agentId).toBe(initial.agentId)
    expect(chatCreated.mcp).toEqual({ planned: 1, attached: [opted.serverId] })
    expect(await replay()).toEqual(chatCreated)
    const chatMcp = (await desiredSettings(chatCreated.agentId)).mcp ?? []
    expect(chatMcp.filter((m) => m.serverId === opted.serverId)).toHaveLength(1)
    expect(chatMcp.filter((m) => m.serverId === manual.serverId)).toHaveLength(0)

    // 4. Delayed provisioning activation via reconcileAgents syncs OrgSynced once activated.
    const stuck = await svc.createAgent({ requestId: uuidv7(), displayName: 'Delayed Activation' })
    // Strip MCP and put back in provisioning to simulate an agent that returned before finish.
    await svc.mcpManage({ operation: 'unassign', serverId: opted.serverId, agentId: stuck.agentId })
    const latest = await mcpServer(management, opted.serverId)
    const stale = { servers: [{ ...latest, syncVersion: latest.syncVersion - 1 }], attached: [] }
    await syncSyncedMcpServersToAgent(
      { env, db: management, models: createAgentModels(), source: 'system', now: Date.now() },
      env.CREDENTIAL_KEK_V1,
      stuck.agentId,
      stale,
    )
    expect(stale.attached).toEqual([])
    expect((await desiredSettings(stuck.agentId)).mcp ?? []).toEqual([])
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

  it('reports both approved attachments when the second push applies the first failed push', async () => {
    stubMcpServer([{ name: 'ping', inputSchema: { type: 'object' } }])
    const svc = agentService()
    const servers: fleet.ApprovedMcpServer[] = []
    for (const name of ['First', 'Second']) {
      const { serverId } = v.parse(
        ServerIdSchema,
        await svc.mcpManage({
          operation: 'add',
          name,
          endpoint: `https://${uuidv7()}.example.com/mcp`,
        }),
      )
      createdServerIds.push(serverId)
      await svc.mcpManage({ operation: 'bearer', serverId, secret: 'fixture' })
      await svc.mcpManage({ operation: 'sync', serverId, discover: true, optIn: true })
      servers.push(await mcpServer(management, serverId))
    }
    const call = {
      env,
      db: management,
      models: createAgentModels(),
      source: 'system' as const,
      now: Date.now(),
    }
    const create = () =>
      workflows.createAgent(call, { requestId: uuidv7(), displayName: 'Final snapshot' })
    const agent = await create()
    const partial = await create()
    const edited = await create()
    const sync = async (agentId: string, approved = servers) => {
      const attached: string[] = []
      await syncSyncedMcpServersToAgent(call, env.CREDENTIAL_KEK_V1, agentId, {
        servers: approved,
        attached,
      })
      return attached.sort()
    }
    const ids = servers.map((s) => s.serverId).sort()
    using push = vi.spyOn(workflows, 'pushDesired').mockRejectedValueOnce(new Error('offline'))
    expect(await sync(agent.agentId)).toEqual(ids)
    expect(push).toHaveBeenCalledTimes(2)
    push.mockRejectedValueOnce(new Error('offline'))
    expect(await sync(partial.agentId, servers.slice(0, 1))).toEqual([])
    expect(await sync(partial.agentId)).toEqual(ids)
    await svc.mcpManage({ operation: 'unassign', serverId: ids[0], agentId: agent.agentId })
    expect(await sync(agent.agentId)).toEqual(ids.slice(1))

    const assign = assignments.assignMcp
    using race = vi
      .spyOn(assignments, 'assignMcp')
      .mockImplementationOnce(async (ctx, kek, input, intent, fence) => {
        await assign({ ...ctx, source: 'system' }, kek, { ...input, readOnly: true })
        return assign(ctx, kek, input, intent, fence)
      })
    await sync(edited.agentId)
    expect(race).toHaveBeenCalledOnce()
    expect((await findAgentById(management, edited.agentId))?.currentVersion).toBe(2)
  })

  it('reports failedAgents when an enabled opted-in server has no active credential', async () => {
    stubMcpServer([{ name: 'ping', inputSchema: { type: 'object' } }])
    const svc = agentService()
    const agent = await svc.createAgent({ requestId: uuidv7(), displayName: 'Missing Cred Agent' })
    expect(agent.status).toBe('active')

    const server = v.parse(
      ServerIdSchema,
      await svc.mcpManage({
        operation: 'add',
        name: 'NoCred',
        endpoint: `https://${uuidv7()}.example.com/mcp`,
      }),
    )
    createdServerIds.push(server.serverId)
    const cred = v.parse(
      CredentialIdSchema,
      await svc.mcpManage({
        operation: 'bearer',
        serverId: server.serverId,
        secret: 'secret',
      }),
    )
    await svc.mcpManage({
      operation: 'sync',
      serverId: server.serverId,
      discover: true,
      optIn: true,
    })
    const status = v.parse(
      StatusSchema,
      await svc.mcpManage({ operation: 'status', serverId: server.serverId }),
    )
    const toolId = status.tools[0]?.toolId
    if (!toolId) throw new Error('Expected discovered tool')

    await svc.mcpManage({
      operation: 'disconnect',
      serverId: server.serverId,
      credentialId: cred.credentialId,
    })

    const result = await svc.mcpManage({
      operation: 'sync',
      serverId: server.serverId,
      discover: false,
      toolIds: [toolId],
      readOnly: true,
    })
    expect(result).toMatchObject({
      committedAgents: 0,
      assignedAgents: 0,
    })
    expect(
      v.parse(v.object({ failedAgents: v.pipe(v.number(), v.integer(), v.minValue(1)) }), result)
        .failedAgents,
    ).toBeGreaterThanOrEqual(1)
  })

  it('preserves a concurrently saved sync policy during an unrelated rename', async () => {
    stubMcpServer([{ name: 'ping', inputSchema: { type: 'object' } }])
    const svc = agentService()
    await svc.createAgent({ requestId: uuidv7(), displayName: 'Rename Race Agent' })

    const server = v.parse(
      ServerIdSchema,
      await svc.mcpManage({
        operation: 'add',
        name: 'RenameOriginal',
        endpoint: `https://${uuidv7()}.example.com/mcp`,
      }),
    )
    createdServerIds.push(server.serverId)
    await svc.mcpManage({ operation: 'bearer', serverId: server.serverId, secret: 'secret' })
    await svc.mcpManage({ operation: 'discover', serverId: server.serverId })
    const status = v.parse(
      StatusSchema,
      await svc.mcpManage({ operation: 'status', serverId: server.serverId }),
    )
    const toolId = status.tools[0]?.toolId
    if (!toolId) throw new Error('Expected tool')

    let intercepted = false
    const db = new Proxy(management, {
      get(target, key) {
        if (key === 'batch') {
          return async (statements: D1PreparedStatement[]) => {
            if (!intercepted) {
              intercepted = true
              await svc.mcpManage({
                operation: 'sync',
                serverId: server.serverId,
                discover: false,
                toolIds: [toolId],
                readOnly: false,
              })
            }
            return target.batch(statements)
          }
        }
        const value: unknown = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })

    await manageMcp(
      { env, db, models: createAgentModels(), source: 'operator', now: Date.now() },
      env.CREDENTIAL_KEK_V1,
      '',
      { operation: 'update', serverId: server.serverId, name: 'Renamed' },
    )
    const after = await mcpServer(management, server.serverId)
    expect(after.name).toBe('Renamed')
    expect(after.syncEnabled).toBe(true)
    expect(after.syncToolIdsJson).toBe(JSON.stringify([toolId]))
    expect(after.syncReadOnly).toBe(false)
  })

  it('preserves saved toolIds when rediscovery temporarily omits a tool and rejects stale explicit selections', async () => {
    stubMcpServer([
      { name: 'alpha', inputSchema: { type: 'object' } },
      { name: 'beta', inputSchema: { type: 'object' } },
    ])
    const svc = agentService()
    const agent = await svc.createAgent({ requestId: uuidv7(), displayName: 'RefreshAgent' })

    const server = v.parse(
      ServerIdSchema,
      await svc.mcpManage({
        operation: 'add',
        name: 'TemporaryOmit',
        endpoint: `https://${uuidv7()}.example.com/mcp`,
      }),
    )
    createdServerIds.push(server.serverId)
    await svc.mcpManage({ operation: 'bearer', serverId: server.serverId, secret: 'secret' })
    await svc.mcpManage({
      operation: 'sync',
      serverId: server.serverId,
      discover: true,
      optIn: true,
    })
    const status = v.parse(
      StatusSchema,
      await svc.mcpManage({ operation: 'status', serverId: server.serverId }),
    )
    const alphaId = status.tools.find((t) => t.remoteName === 'alpha')?.toolId
    const betaId = status.tools.find((t) => t.remoteName === 'beta')?.toolId
    if (!alphaId || !betaId) throw new Error('Expected both tools')

    // Rediscovery omits beta temporarily: durable selection must retain [alphaId, betaId].
    stubMcpServer([{ name: 'alpha', inputSchema: { type: 'object' } }])
    await svc.mcpManage({ operation: 'sync', serverId: server.serverId, discover: true })
    expect((await mcpServer(management, server.serverId)).syncToolIdsJson).toBe(
      JSON.stringify([alphaId, betaId]),
    )
    expect(
      (await desiredSettings(agent.agentId)).mcp
        ?.filter((m) => m.serverId === server.serverId)
        .map((m) => m.toolId),
    ).toEqual([alphaId])

    // Explicit save referencing absent betaId must reject instead of saving [].
    expect(
      await rpcRejection(
        svc.mcpManage({
          operation: 'sync',
          serverId: server.serverId,
          discover: false,
          toolIds: [betaId],
        }),
      ),
    ).toContain('mcp_tool_selection_stale')
    expect((await mcpServer(management, server.serverId)).syncToolIdsJson).toBe(
      JSON.stringify([alphaId, betaId]),
    )

    // When beta returns on the next scan, refresh automatically restores it.
    stubMcpServer([
      { name: 'alpha', inputSchema: { type: 'object' } },
      { name: 'beta', inputSchema: { type: 'object' } },
    ])
    await svc.mcpManage({ operation: 'sync', serverId: server.serverId, discover: true })
    expect(
      (await desiredSettings(agent.agentId)).mcp
        ?.filter((m) => m.serverId === server.serverId)
        .map((m) => m.toolId),
    ).toEqual([alphaId, betaId])

    // Explicit empty selection still succeeds.
    await svc.mcpManage({
      operation: 'sync',
      serverId: server.serverId,
      discover: false,
      toolIds: [],
    })
    expect((await mcpServer(management, server.serverId)).syncToolIdsJson).toBe('[]')
  })

  it('pins syncCredentialId across lifecycle syncs and supports OAuth transactionId retries', async () => {
    stubMcpServer([{ name: 'run', inputSchema: { type: 'object' } }])
    const svc = agentService()
    const firstAgent = await svc.createAgent({ requestId: uuidv7(), displayName: 'PinA' })

    const server = v.parse(
      ServerIdSchema,
      await svc.mcpManage({
        operation: 'add',
        name: 'PinnedCredServer',
        endpoint: `https://${uuidv7()}.example.com/mcp`,
      }),
    )
    createdServerIds.push(server.serverId)
    const credA = v.parse(
      CredentialIdSchema,
      await svc.mcpManage({ operation: 'bearer', serverId: server.serverId, secret: 'sec-a' }),
    )
    const credB = v.parse(
      CredentialIdSchema,
      await svc.mcpManage({ operation: 'bearer', serverId: server.serverId, secret: 'sec-b' }),
    )

    await svc.mcpManage({
      operation: 'sync',
      serverId: server.serverId,
      credentialId: credB.credentialId,
      discover: true,
      optIn: true,
    })
    expect((await mcpServer(management, server.serverId)).syncCredentialId).toBe(credB.credentialId)
    expect(
      (await desiredSettings(firstAgent.agentId)).mcp?.find((m) => m.serverId === server.serverId)
        ?.credentialId,
    ).toBe(credB.credentialId)

    // Subsequent agent creation uses pinned credB even though older credA is also active.
    const secondAgent = await svc.createAgent({ requestId: uuidv7(), displayName: 'PinB' })
    expect(
      (await desiredSettings(secondAgent.agentId)).mcp?.find((m) => m.serverId === server.serverId)
        ?.credentialId,
    ).toBe(credB.credentialId)

    // Revoking pinned credB must NOT silently switch lifecycle sync to credA.
    await svc.mcpManage({
      operation: 'disconnect',
      serverId: server.serverId,
      credentialId: credB.credentialId,
    })
    const thirdAgent = await svc.createAgent({ requestId: uuidv7(), displayName: 'PinC' })
    expect(
      ((await desiredSettings(thirdAgent.agentId)).mcp ?? []).filter(
        (m) => m.serverId === server.serverId,
      ),
    ).toEqual([])

    // Retrying with completed OAuth transactionId resolves credA and pins it cleanly.
    const txId = uuidv7()
    const now = Date.now()
    await insertMcpOauthTransactionWithStatus(management, {
      requestId: null,
      transactionId: txId,
      serverId: server.serverId,
      serverRevision: (await mcpServer(management, server.serverId)).revision,
      stateDigest: uuidv7(),
      browserDigest: uuidv7(),
      bindingJson: '{}',
      verifierId: uuidv7(),
      status: 'completed',
      credentialId: credA.credentialId,
      expiresAt: now + 60_000,
      createdAt: now,
    })
    await svc.mcpManage({
      operation: 'sync',
      serverId: server.serverId,
      transactionId: txId,
      discover: true,
      optIn: true,
    })
    expect((await mcpServer(management, server.serverId)).syncCredentialId).toBe(credA.credentialId)
    expect(
      (await desiredSettings(thirdAgent.agentId)).mcp?.find((m) => m.serverId === server.serverId)
        ?.credentialId,
    ).toBe(credA.credentialId)
  })

  it.each([true, false])(
    'preserves a manual readOnly=%s policy on first opt-in and respects agent opt-outs on resync',
    async (readOnly) => {
      stubMcpServer([{ name: 'mutate', inputSchema: { type: 'object' } }])
      const svc = agentService()
      const agent = await svc.createAgent({ requestId: uuidv7(), displayName: 'ReadOnlyDefault' })

      const server = v.parse(
        ServerIdSchema,
        await svc.mcpManage({
          operation: 'add',
          name: 'ManualWriteThenOptIn',
          endpoint: `https://${uuidv7()}.example.com/mcp`,
        }),
      )
      createdServerIds.push(server.serverId)
      const cred = v.parse(
        CredentialIdSchema,
        await svc.mcpManage({ operation: 'bearer', serverId: server.serverId, secret: 'sec' }),
      )
      await svc.mcpManage({ operation: 'discover', serverId: server.serverId })
      const status = v.parse(
        StatusSchema,
        await svc.mcpManage({ operation: 'status', serverId: server.serverId }),
      )
      const toolId = status.tools[0]?.toolId
      if (!toolId || !status.server.catalogDigest) throw new Error('Expected tool and digest')

      await svc.mcpManage({
        operation: 'assign',
        serverId: server.serverId,
        credentialId: cred.credentialId,
        agentId: agent.agentId,
        toolIds: [toolId],
        catalogDigest: status.server.catalogDigest,
        readOnly,
      })

      const synced = await svc.mcpManage({
        operation: 'sync',
        serverId: server.serverId,
        discover: true,
        optIn: true,
      })
      expect(synced).toMatchObject({ readOnly })
      const { settings, version } = await svc.getConfig(agent.agentId)
      const tool = settings.mcp?.find((m) => m.serverId === server.serverId)
      if (!tool) throw new Error('Expected assignment')
      expect(tool.readOnly !== false).toBe(readOnly)
      if (!readOnly) expect(settings.toolPolicy?.[tool.modelName]).toBe('auto')
      await svc.updateConfig(agent.agentId, {
        requestId: uuidv7(),
        expectedVersion: version,
        settings: {
          ...settings,
          disabledMcpServerIds: [server.serverId],
          tools: settings.tools.filter((name) => name !== tool.modelName),
        },
      })
      await expect(guardMcpSelection(management, agent.agentId, tool)).rejects.toThrow(
        'mcp_tool_disabled',
      )
      await svc.mcpManage({ operation: 'sync', serverId: server.serverId, readOnly: true })
      const updated = await desiredSettings(agent.agentId)
      expect(updated.tools).not.toContain(tool.modelName)
      const refreshed = updated.mcp?.find((m) => m.serverId === server.serverId)
      if (!refreshed) throw new Error('Expected refreshed assignment')
      expect(refreshed.readOnly).toBeUndefined()
      await expect(guardMcpSelection(management, agent.agentId, refreshed)).rejects.toThrow(
        'mcp_tool_disabled',
      )
      expect(updated.disabledMcpServerIds).toEqual([server.serverId])
    },
  )

  it('strips disallowed prior assignments before committing enabled = 1 on re-enable', async () => {
    stubMcpServer([{ name: 'admin', inputSchema: { type: 'object' } }])
    const svc = agentService()
    const agent = await svc.createAgent({ requestId: uuidv7(), displayName: 'PreEnableAgent' })

    const server = v.parse(
      ServerIdSchema,
      await svc.mcpManage({
        operation: 'add',
        name: 'PreEnableServer',
        endpoint: `https://${uuidv7()}.example.com/mcp`,
      }),
    )
    createdServerIds.push(server.serverId)
    await svc.mcpManage({ operation: 'bearer', serverId: server.serverId, secret: 'sec' })
    await svc.mcpManage({
      operation: 'sync',
      serverId: server.serverId,
      discover: true,
      optIn: true,
    })
    const status = v.parse(
      StatusSchema,
      await svc.mcpManage({ operation: 'status', serverId: server.serverId }),
    )
    const toolId = status.tools[0]?.toolId
    if (!toolId) throw new Error('Expected tool')

    await svc.mcpManage({
      operation: 'sync',
      serverId: server.serverId,
      discover: false,
      toolIds: [toolId],
      readOnly: false,
    })
    await svc.mcpManage({ operation: 'update', serverId: server.serverId, enabled: false })
    await svc.mcpManage({
      operation: 'sync',
      serverId: server.serverId,
      discover: false,
      toolIds: [],
      readOnly: true,
    })

    // Conflicting write assignment still exists while disabled; it must be removed BEFORE enabled = 1.
    expect(
      await listMcpAssignmentsByAgentServer(management, {
        agentId: agent.agentId,
        serverId: server.serverId,
      }),
    ).toHaveLength(1)

    let batchCalls = 0
    const db = new Proxy(management, {
      get(target, key) {
        if (key === 'batch') {
          return async (statements: D1PreparedStatement[]) => {
            batchCalls += 1
            if (batchCalls >= 2) {
              expect(
                await listMcpAssignmentsByAgentServer(management, {
                  agentId: agent.agentId,
                  serverId: server.serverId,
                }),
              ).toEqual([])
              expect((await mcpServer(management, server.serverId)).enabled).toBe(false)
            }
            return target.batch(statements)
          }
        }
        const value: unknown = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })

    await manageMcp(
      { env, db, models: createAgentModels(), source: 'operator', now: Date.now() },
      env.CREDENTIAL_KEK_V1,
      '',
      { operation: 'update', serverId: server.serverId, enabled: true },
    )
    expect(
      await listMcpAssignmentsByAgentServer(management, {
        agentId: agent.agentId,
        serverId: server.serverId,
      }),
    ).toEqual([])
  })

  it('fences assignMcp with syncVersion so a superseded sync cannot overwrite newer policy', async () => {
    stubMcpServer([{ name: 'edit', inputSchema: { type: 'object' } }])
    const svc = agentService()
    const agent = await svc.createAgent({ requestId: uuidv7(), displayName: 'FenceAgent' })

    const server = v.parse(
      ServerIdSchema,
      await svc.mcpManage({
        operation: 'add',
        name: 'FencedSyncServer',
        endpoint: `https://${uuidv7()}.example.com/mcp`,
      }),
    )
    createdServerIds.push(server.serverId)
    await svc.mcpManage({ operation: 'bearer', serverId: server.serverId, secret: 'sec' })
    await svc.mcpManage({
      operation: 'sync',
      serverId: server.serverId,
      discover: true,
      optIn: true,
      readOnly: true,
    })
    const status = v.parse(
      StatusSchema,
      await svc.mcpManage({ operation: 'status', serverId: server.serverId }),
    )
    const toolId = status.tools[0]?.toolId
    if (!toolId) throw new Error('Expected tool')

    // Stale sync saves readOnly: false, then pauses right before assignMcp batch while a newer sync restores readOnly: true.
    let batchCount = 0
    const db = new Proxy(management, {
      get(target, key) {
        if (key === 'batch') {
          return async (statements: D1PreparedStatement[]) => {
            batchCount += 1
            if (batchCount === 2) {
              await svc.mcpManage({
                operation: 'sync',
                serverId: server.serverId,
                discover: false,
                toolIds: [toolId],
                readOnly: true,
              })
            }
            return target.batch(statements)
          }
        }
        const value: unknown = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })

    const staleResult = v.parse(
      v.object({ committedAgents: v.number(), failedAgents: v.number() }),
      await manageMcp(
        { env, db, models: createAgentModels(), source: 'operator', now: Date.now() },
        env.CREDENTIAL_KEK_V1,
        '',
        {
          operation: 'sync',
          serverId: server.serverId,
          discover: false,
          toolIds: [toolId],
          readOnly: false,
        },
      ),
    )
    expect(staleResult.failedAgents).toBeGreaterThanOrEqual(1)
    expect((await mcpServer(management, server.serverId)).syncReadOnly).toBe(true)
    expect(
      (await desiredSettings(agent.agentId)).mcp?.find((m) => m.serverId === server.serverId)
        ?.readOnly,
    ).toBeUndefined()
  })

  it('retries missed MCP sync on already-active unsynced working agents during reconcileAgents and updates resume appliedVersion', async () => {
    stubMcpServer([{ name: 'lookup', inputSchema: { type: 'object' } }])
    const svc = agentService()

    const server = v.parse(
      ServerIdSchema,
      await svc.mcpManage({
        operation: 'add',
        name: 'ReconcileActiveServer',
        endpoint: `https://${uuidv7()}.example.com/mcp`,
      }),
    )
    createdServerIds.push(server.serverId)
    await svc.mcpManage({ operation: 'bearer', serverId: server.serverId, secret: 'sec' })
    await svc.mcpManage({
      operation: 'sync',
      serverId: server.serverId,
      discover: true,
      optIn: true,
    })

    // newAgentId creates an active working agent whose object_status is still NULL, matching
    // finishProvisioning committing active before throwing during syncObject.
    const missedAgentId = await newAgentId()
    expect(
      ((await desiredSettings(missedAgentId)).mcp ?? []).filter(
        (m) => m.serverId === server.serverId,
      ),
    ).toEqual([])

    const reconcileCall = {
      env,
      db: management,
      models: createAgentModels(),
      source: 'system' as const,
      now: Date.now(),
    }
    const onActivated = async (activatedId: string) => {
      await syncSyncedMcpServersToAgent(reconcileCall, env.CREDENTIAL_KEK_V1, activatedId)
    }
    for (let run = 0; run < 3; run += 1) {
      await reconcileAgents({ ...reconcileCall, now: Date.now() }, onActivated)
      if (
        ((await desiredSettings(missedAgentId)).mcp ?? []).some(
          (m) => m.serverId === server.serverId,
        )
      ) {
        break
      }
    }
    expect(
      (await desiredSettings(missedAgentId)).mcp?.filter((m) => m.serverId === server.serverId),
    ).toHaveLength(1)

    // When resumed agent's selection already matches but appliedVersion < currentVersion,
    // resumeAgent pushes desired version and returns updated appliedVersion / pending: false.
    await svc.pauseAgent(missedAgentId)
    const pausedRow = await findAgentById(management, missedAgentId)
    if (!pausedRow) throw new Error('Expected agent row')
    await updateAgentVersions(management, {
      currentVersion: pausedRow.currentVersion,
      appliedVersion: 0,
      agentId: missedAgentId,
    })
    const resumed = await svc.resumeAgent(missedAgentId)
    expect(resumed.appliedVersion).toBe(pausedRow.currentVersion)
    expect(resumed.pending).toBe(false)
  })
})
