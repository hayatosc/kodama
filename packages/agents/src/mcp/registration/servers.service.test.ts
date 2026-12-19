import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { Agent } from '../../agent/agent.ts'
import { createAgentModels } from '../../control-plane/models.ts'
import { versionRow } from '../../control-plane/versions.service.ts'
import { deleteAgent } from '../../control-plane/workflows/lifecycle.service.ts'
import { purgeAgent } from '../../control-plane/workflows/purge.service.ts'
import { requireProviderCredential } from '../../credentials/validation.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import {
  desiredSettings,
  management,
  newAgentId,
  updateSettings,
} from '../../testing/management.ts'
import {
  listMcpAssignmentsByAgent,
  listMcpAssignmentsByAgentServer,
  updateCredentialLease,
} from '../../testing/test-db.repository.ts'
import { disconnectMcp } from '../authorization/refresh.service.ts'
import * as vaultService from '../authorization/vault.service.ts'
import { mcpAgentGrant, putMcpBearer } from '../authorization/vault.service.ts'
import { MCP_PROTOCOL } from '../connection/transport.ts'
import {
  findMcpToolById,
  insertMcpAssignmentStatement,
  listMcpRevocationRecipients,
  moveMcpRevocationCursor,
} from './catalog.repository.ts'
import * as catalog from './catalog.repository.ts'
import { guardMcpSelection, mcpServer, registerMcpCatalog } from './catalog.service.ts'
import { mcpCatalogNotices } from './notifications.service.ts'
import { manageMcp, unassignMcp } from './operations.service.ts'
import { assignMcp, disableMcp, discoverMcp, notifyMcpAssignments } from './servers.service.ts'

async function storedServer(endpoint: string, now: number) {
  const serverId = uuidv7()
  await catalog
    .insertMcpServerStatement(management, {
      serverId,
      shortId: serverId.replaceAll('-', '').slice(12),
      name: 'fixture',
      endpoint,
      createdAt: now,
      updatedAt: now,
    })
    .run()
  return mcpServer(management, serverId)
}

async function fixture(storedEndpoint?: string) {
  const agentId = await newAgentId()
  const call = {
    env,
    db: management,
    models: createAgentModels(),
    source: 'operator' as const,
    now: Date.now(),
  }
  const server = storedEndpoint
    ? await storedServer(storedEndpoint, call.now)
    : await registerMcpCatalog(
        management,
        'fixture',
        `https://${uuidv7()}.example.com/mcp`,
        call.now,
      )
  const credential = await putMcpBearer(
    management,
    env.CREDENTIAL_KEK_V1,
    server.serverId,
    'fixture-bearer',
  )
  let definitions = [
    { name: 'read', description: 'Read selected records', inputSchema: { type: 'object' } },
  ]
  let listChanged = false
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, options) => {
    if (options?.method === 'DELETE') return new Response(null, { status: 204 })
    const body: unknown = JSON.parse(typeof options?.body === 'string' ? options.body : '{}')
    if (!body || typeof body !== 'object' || !('method' in body))
      throw new Error('Bad fixture request')
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (!('id' in body)) throw new Error('Missing fixture ID')
    const result = {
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
    }
    if (listChanged && body.method === 'tools/list')
      return new Response(
        `data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })}\n\ndata: ${JSON.stringify(result)}\n\n`,
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    return Response.json(result)
  })
  vi.stubGlobal('fetch', fetcher)
  const discovered = await discoverMcp(
    call,
    env.CREDENTIAL_KEK_V1,
    server.serverId,
    credential.credentialId,
  )
  const tool = discovered.tools[0]
  if (!tool) throw new Error('Missing fixture tool')
  const selection = {
    serverId: server.serverId,
    credentialId: credential.credentialId,
    agentId,
    toolIds: [tool.toolId],
    catalogDigest: discovered.catalogDigest,
    readOnly: true as const,
  }
  return {
    call,
    server,
    credential,
    agentId,
    tool,
    selection,
    fetcher,
    setListChanged: (value: boolean) => {
      listChanged = value
    },
    change: (next: typeof definitions) => {
      definitions = next
    },
  }
}

afterEach(() => vi.unstubAllGlobals())

it.each([
  'https://mcp.vercel.com/',
  'https://mcp.vercel.com',
  'https://mcp.stripe.com/',
  'https://mcp.stripe.com',
  'https://api.githubcopilot.com/mcp/',
  'https://api.githubcopilot.com/mcp',
  'https://mcp.linear.app/mcp/',
])('preserves the connection when renaming a preset stored as %s', async (stored) => {
  const { call, server, credential, selection } = await fixture(stored)
  const endpoint = stored.endsWith('/') ? stored.slice(0, -1) : `${stored}/`
  const { serverId } = server
  const updated = await manageMcp(call, env.CREDENTIAL_KEK_V1, '', {
    operation: 'update',
    serverId,
    name: 'Renamed',
    endpoint,
  })
  expect(updated).toMatchObject({
    serverId,
    name: 'Renamed',
    endpoint: stored,
    enabled: true,
    revision: server.revision,
    catalogDigest: selection.catalogDigest,
  })
  await expect(
    vaultService.mcpToken(management, env.CREDENTIAL_KEK_V1, serverId, credential.credentialId),
  ).resolves.toMatchObject({ value: { endpoint: stored } })
  await expect(registerMcpCatalog(management, 'Again', endpoint, call.now)).resolves.toMatchObject({
    serverId,
  })
  await manageMcp(call, env.CREDENTIAL_KEK_V1, '', {
    operation: 'delete',
    serverId,
    expectedRevision: server.revision,
  })
})

describe('MCP assignments', () => {
  it.each(['delete', 'move'])(
    'removes assigned and disconnected tools on %s without reusing secrets',
    async (action) => {
      const { call, server, selection, credential, agentId, tool } = await fixture()
      const { serverId, revision: expectedRevision } = server
      const manage = (input: Record<string, unknown>) =>
        manageMcp(call, env.CREDENTIAL_KEK_V1, '', { serverId, expectedRevision, ...input })
      await assignMcp(call, env.CREDENTIAL_KEK_V1, selection)
      await manage({ operation: 'update', name: 'Renamed' })
      expect((await desiredSettings(agentId)).tools).toContain(tool.modelName)
      await mcpAgentGrant(management, agentId, credential.credentialId)
      if (action === 'delete') {
        await disconnectMcp(management, env.CREDENTIAL_KEK_V1, serverId, credential.credentialId)
        await manage({ operation: 'delete' })
        await expect(mcpServer(management, serverId)).rejects.toThrow('mcp_server_not_found')
      } else {
        await manage({ operation: 'update', endpoint: `https://${uuidv7()}.example.com/moved` })
        expect(await mcpServer(management, serverId)).toMatchObject({
          enabled: false,
          syncEnabled: false,
          catalogDigest: null,
          inspectedAt: null,
          revision: expectedRevision + 1,
        })
        await expect(manage({ operation: 'bearer', secret: 'old-tab' })).rejects.toThrow(
          'mcp_server_changed',
        )
        await expect(manage({ operation: 'delete' })).rejects.toThrow('mcp_server_changed')
      }
      expect(await findMcpToolById(management, tool.toolId)).toBeUndefined()
      expect((await desiredSettings(agentId)).tools).not.toContain(tool.modelName)
      expect(await listMcpAssignmentsByAgent(management, { agentId })).toHaveLength(0)
      await expect(mcpAgentGrant(management, agentId, credential.credentialId)).rejects.toThrow(
        'mcp_assignment_revoked',
      )
      await expect(
        vaultService.mcpSecret(
          management,
          env.CREDENTIAL_KEK_V1,
          serverId,
          credential.credentialId,
        ),
      ).rejects.toThrow('mcp_auth_required')
      const fresh = await registerMcpCatalog(management, 'New', server.endpoint, Date.now())
      expect(fresh.serverId).not.toBe(serverId)
    },
  )

  it('synchronizes an explicitly public connection without sending an Authorization header', async () => {
    const { call, server, fetcher } = await fixture()
    fetcher.mockClear()
    const { credentialId } = await putMcpBearer(
      management,
      env.CREDENTIAL_KEK_V1,
      server.serverId,
      null,
    )
    await discoverMcp(call, env.CREDENTIAL_KEK_V1, server.serverId, credentialId)
    expect(fetcher.mock.calls.length).toBeGreaterThan(0)
    for (const [, options] of fetcher.mock.calls)
      expect(new Headers(options?.headers).has('Authorization')).toBe(false)
  })

  it('stops waiting on a held refresh lease at the initialization deadline', async () => {
    const { call, credential, server, fetcher } = await fixture()
    fetcher.mockClear()
    await updateCredentialLease(management, {
      credentialId: credential.credentialId,
      leaseId: uuidv7(),
      leaseExpiresAt: Date.now() + 30_000,
    })
    const phase = new AbortController()
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    const deadlines = vi
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation((ms) => (ms === 5_000 ? phase.signal : timeout(ms)))
    const read = vaultService.mcpToken
    const reads = vi
      .spyOn(vaultService, 'mcpToken')
      .mockImplementationOnce(async (...args) => {
        const stored = await read(...args)
        phase.abort(new Error('mcp_interrupted'))
        return stored
      })
      .mockRejectedValueOnce(new Error('mcp_lease_wait_exceeded_phase'))
    try {
      await expect(
        discoverMcp(call, env.CREDENTIAL_KEK_V1, server.serverId, credential.credentialId),
      ).rejects.toThrow('mcp_interrupted')
      expect(reads).toHaveBeenCalledTimes(1)
      expect(fetcher).not.toHaveBeenCalled()
    } finally {
      deadlines.mockRestore()
      reads.mockRestore()
    }
  })

  it('bounds daily catalog delivery, advances across failed pairs and wraps for retries', async () => {
    const a = await fixture()
    const b = await fixture()
    const [first, second] = a.server.serverId < b.server.serverId ? [a, b] : [b, a]
    const ids = []
    for (let i = 0; i < 101; i++) ids.push(await newAgentId(undefined, false))
    ids.sort()
    const boundary = ids[99]
    if (!boundary) throw new Error('Missing page boundary')
    const assignment = (agentId: string, { tool, credential }: typeof first) =>
      insertMcpAssignmentStatement(management, {
        agentId,
        ...tool,
        credentialId: credential.credentialId,
      })
    await management.batch([
      ...ids.map((id) => assignment(id, first)),
      assignment(boundary, second),
    ])
    const locate = vi.spyOn(env.AGENTS, 'getByName').mockImplementation(() => {
      throw new Error('Object unavailable')
    })
    try {
      await notifyMcpAssignments(first.call)
      expect(locate.mock.calls.map(([id]) => id)).toEqual(ids.slice(0, 100))
      locate.mockClear()
      await notifyMcpAssignments(first.call, first.server.serverId)
      expect(locate.mock.calls.map(([id]) => id).sort()).toEqual(ids)
      locate.mockClear()
      await notifyMcpAssignments(first.call)
      expect(locate.mock.calls.map(([id]) => id)).toEqual([...ids.slice(100), boundary])
      locate.mockClear()
      await notifyMcpAssignments(first.call)
      expect(locate.mock.calls.map(([id]) => id)).toEqual(ids.slice(0, 100))
    } finally {
      locate.mockRestore()
    }
  })

  it.each(['after selection', 'before commit'])(
    'finishes a server reset when an agent starts deleting %s',
    async (timing) => {
      const { call, server, agentId, selection, tool } = await fixture()
      const other = await newAgentId()
      const assigned = await assignMcp(call, env.CREDENTIAL_KEK_V1, selection)
      await assignMcp(call, env.CREDENTIAL_KEK_V1, { ...selection, agentId: other })
      const list = catalog.listMcpConfigUsers
      const batch = management.batch.bind(management)
      const race =
        timing === 'after selection'
          ? vi.spyOn(catalog, 'listMcpConfigUsers').mockImplementationOnce(async (...args) => {
              const users = await list(...args)
              await deleteAgent(call, agentId)
              return users
            })
          : vi.spyOn(management, 'batch').mockImplementationOnce(async (statements) => {
              await deleteAgent(call, agentId)
              return batch(statements)
            })
      const { serverId, revision: expectedRevision } = server
      const endpoint = `https://${uuidv7()}.example.com/moved`
      try {
        await manageMcp(call, env.CREDENTIAL_KEK_V1, '', {
          serverId,
          expectedRevision,
          ...(timing === 'after selection'
            ? { operation: 'delete' }
            : { operation: 'update', endpoint }),
        })
        expect(race).toHaveBeenCalled()
      } finally {
        race.mockRestore()
      }
      if (timing === 'after selection')
        await expect(mcpServer(management, serverId)).rejects.toThrow('mcp_server_not_found')
      else
        expect(await mcpServer(management, serverId)).toMatchObject({
          endpoint,
          revision: expectedRevision + 1,
        })
      expect(await versionRow(management, agentId, assigned.version + 1)).toBeUndefined()
      expect((await desiredSettings(other)).tools).not.toContain(tool.modelName)
      expect(await listMcpAssignmentsByAgent(management, { agentId })).toHaveLength(0)
    },
  )

  it('does not clear an assignment added after the reset was planned', async () => {
    const { call, server, selection, agentId, tool } = await fixture()
    const batch = management.batch.bind(management)
    const race = vi.spyOn(management, 'batch').mockImplementationOnce(async (statements) => {
      await assignMcp(call, env.CREDENTIAL_KEK_V1, selection)
      return batch(statements)
    })
    try {
      await expect(
        manageMcp(call, env.CREDENTIAL_KEK_V1, '', {
          operation: 'delete',
          serverId: server.serverId,
          expectedRevision: server.revision,
        }),
      ).rejects.toThrow('mcp_server_changed')
    } finally {
      race.mockRestore()
    }
    expect((await desiredSettings(agentId)).tools).toContain(tool.modelName)
    expect(await listMcpAssignmentsByAgent(management, { agentId })).toHaveLength(1)
  })

  it('reports a competing endpoint move without clearing the losing server', async () => {
    const { call, server, selection, tool, agentId, credential } = await fixture()
    await assignMcp(call, env.CREDENTIAL_KEK_V1, selection)
    const other = await registerMcpCatalog(
      management,
      'Other',
      `https://${uuidv7()}.example.com/original`,
      call.now,
    )
    const endpoint = `https://${uuidv7()}.example.com/shared`
    const move = (serverId: string) =>
      manageMcp(call, env.CREDENTIAL_KEK_V1, '', { operation: 'update', serverId, endpoint })
    const batch = management.batch.bind(management)
    const race = vi.spyOn(management, 'batch').mockImplementationOnce(async (statements) => {
      await move(other.serverId)
      return batch(statements)
    })
    try {
      await expect(move(server.serverId)).rejects.toThrow(/^mcp_endpoint_in_use$/u)
    } finally {
      race.mockRestore()
    }
    expect((await mcpServer(management, other.serverId)).endpoint).toBe(endpoint)
    expect((await mcpServer(management, server.serverId)).endpoint).toBe(server.endpoint)
    expect((await desiredSettings(agentId)).tools).toContain(tool.modelName)
    await mcpAgentGrant(management, agentId, credential.credentialId)
    expect(await findMcpToolById(management, tool.toolId)).toBeDefined()
  })

  it('cannot write a version after a purge racing unassignment', async () => {
    const { call, agentId, selection, server } = await fixture()
    const assigned = await assignMcp(call, env.CREDENTIAL_KEK_V1, selection)
    const db = new Proxy(management, {
      get(target, key) {
        if (key === 'batch')
          return async (statements: D1PreparedStatement[]) => {
            const deleted = await deleteAgent(call, agentId)
            if (deleted.purgeAfter === undefined) throw new Error('Missing purge deadline')
            await expect(unassignMcp(call, agentId, server.serverId)).rejects.toThrow(
              'mcp_agent_unavailable',
            )
            const purged = await purgeAgent({ ...call, now: deleted.purgeAfter }, agentId)
            expect(purged.status).toBe('deleted')
            return target.batch(statements)
          }
        const value: unknown = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    await expect(unassignMcp({ ...call, db }, agentId, server.serverId)).rejects.toThrow(/CHECK/iu)
    expect(await versionRow(management, agentId, assigned.version + 1)).toBeUndefined()
  })

  it('reports only the current endpoint catalog, even after a revision change', async () => {
    const { call, server, tool, change } = await fixture()
    const { serverId } = server
    const status = () =>
      manageMcp(call, env.CREDENTIAL_KEK_V1, '', { operation: 'status', serverId })
    await disableMcp(call, serverId)
    expect(await status()).toMatchObject({
      server: { revision: server.revision + 1 },
      tools: [{ toolId: tool.toolId }],
    })
    const endpoint = `https://${uuidv7()}.example.com/moved`
    await manageMcp(call, env.CREDENTIAL_KEK_V1, '', { operation: 'update', serverId, endpoint })
    expect(await status()).toMatchObject({ server: { endpoint, catalogDigest: null }, tools: [] })

    change([{ name: 'new_tool', description: 'New endpoint', inputSchema: { type: 'object' } }])
    await discoverMcp(call, env.CREDENTIAL_KEK_V1, serverId, undefined)
    expect(await status()).toMatchObject({
      server: { endpoint },
      tools: [{ remoteName: 'new_tool' }],
    })
  })

  it('does not re-enable an explicitly disabled server when discovery publishes again', async () => {
    const { call, agentId, server, selection } = await fixture()
    await assignMcp(call, env.CREDENTIAL_KEK_V1, selection)
    const selected = (await desiredSettings(agentId)).mcp?.[0]
    if (!selected) throw new Error('Missing selection')
    const update = (enabled: boolean) =>
      manageMcp(call, env.CREDENTIAL_KEK_V1, '', {
        operation: 'update',
        serverId: server.serverId,
        enabled,
      })
    await update(false)
    await manageMcp(call, env.CREDENTIAL_KEK_V1, '', {
      operation: 'discover',
      serverId: server.serverId,
    })
    await expect(guardMcpSelection(management, agentId, selected)).rejects.toThrow()
    await update(true)
    expect(await guardMcpSelection(management, agentId, selected)).toMatchObject({
      remoteName: 'read',
    })
  })

  it('pages only desired selections that still reference an inactive credential', async () => {
    const { call, server, selection, credential, agentId } = await fixture()
    const second = await newAgentId()
    await assignMcp(call, env.CREDENTIAL_KEK_V1, selection)
    await assignMcp(call, env.CREDENTIAL_KEK_V1, { ...selection, agentId: second })
    const unused = await putMcpBearer(management, env.CREDENTIAL_KEK_V1, server.serverId, 'unused')
    await disconnectMcp(management, env.CREDENTIAL_KEK_V1, server.serverId, unused.credentialId)
    await disconnectMcp(management, env.CREDENTIAL_KEK_V1, server.serverId, credential.credentialId)
    const ids = [agentId, second].sort()
    for (const id of ids) {
      expect(await listMcpRevocationRecipients(management, 1)).toEqual([
        { agentId: id, credentialId: credential.credentialId },
      ])
      await moveMcpRevocationCursor(management, id, credential.credentialId)
    }
    expect(await listMcpRevocationRecipients(management, 1)).toEqual([])
    await moveMcpRevocationCursor(management, '', '')
  })

  it('preserves the committed disconnect result when immediate notification fails', async () => {
    const { call, agentId, selection, server, credential } = await fixture()
    await assignMcp(call, env.CREDENTIAL_KEK_V1, selection)
    const notice = vi
      .spyOn(Agent.prototype, 'mcpCredentialNotice')
      .mockRejectedValueOnce(new Error('Unavailable'))
    const result = await manageMcp(call, env.CREDENTIAL_KEK_V1, '', {
      operation: 'disconnect',
      serverId: server.serverId,
      credentialId: credential.credentialId,
    })
    expect(notice).toHaveBeenCalledOnce()
    expect(result).toEqual({ status: 'revoked', externalRevocation: 'unavailable' })
    await expect(
      updateSettings(agentId, { model: { provider: 'xai', modelId: 'grok-4.3' } }),
    ).rejects.toThrow('mcp_assignment_invalid:')
    expect(await listMcpRevocationRecipients(management, 100)).toContainEqual({
      agentId,
      credentialId: credential.credentialId,
    })
  })

  it('removes only superseded grants on replacement and unassignment', async () => {
    const { call, agentId, selection, server, credential } = await fixture()
    const other = await newAgentId()
    const replacement = await putMcpBearer(
      management,
      env.CREDENTIAL_KEK_V1,
      server.serverId,
      'second-fixture-bearer',
    )
    await assignMcp(call, env.CREDENTIAL_KEK_V1, { ...selection, agentId: other })
    await assignMcp(call, env.CREDENTIAL_KEK_V1, selection)
    await assignMcp(call, env.CREDENTIAL_KEK_V1, {
      ...selection,
      credentialId: replacement.credentialId,
    })
    await expect(mcpAgentGrant(management, agentId, credential.credentialId)).rejects.toThrow(
      'mcp_assignment_revoked',
    )
    await mcpAgentGrant(management, agentId, replacement.credentialId)
    await unassignMcp(call, agentId, server.serverId)
    await expect(mcpAgentGrant(management, agentId, replacement.credentialId)).rejects.toThrow(
      'mcp_assignment_revoked',
    )
    await mcpAgentGrant(management, other, credential.credentialId)
  })

  it('records a duplicate tool name as an inspection error without publishing the catalog', async () => {
    const { call, server, tool, credential, change } = await fixture()
    const before = await mcpServer(management, server.serverId)
    const duplicate = {
      name: 'other',
      description: 'Another tool',
      inputSchema: { type: 'object' },
    }
    change([duplicate, duplicate])
    await expect(
      discoverMcp(call, env.CREDENTIAL_KEK_V1, server.serverId, credential.credentialId),
    ).rejects.toThrow('mcp_catalog_invalid')
    expect(await mcpServer(management, server.serverId)).toMatchObject({
      inspectionError: 'mcp_catalog_invalid',
      catalogDigest: before.catalogDigest,
      catalogVersion: before.catalogVersion,
    })
    expect(await findMcpToolById(management, tool.toolId)).toMatchObject({
      digest: tool.digest,
      present: true,
    })
  })

  it('preserves discovery list-change notices without rediscovery or changing assignments', async () => {
    const { call, agentId, selection, server, credential, fetcher, setListChanged } =
      await fixture()
    await assignMcp(call, env.CREDENTIAL_KEK_V1, selection)
    const settings = await desiredSettings(agentId)
    setListChanged(true)
    fetcher.mockClear()
    await discoverMcp(call, env.CREDENTIAL_KEK_V1, server.serverId, credential.credentialId)
    expect((await mcpServer(management, server.serverId)).stale).toBe(true)
    expect(await mcpCatalogNotices(management, agentId, server.serverId)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ summary: expect.stringContaining('catalog_stale') }),
      ]),
    )
    expect(await desiredSettings(agentId)).toEqual(settings)
    expect(fetcher).toHaveBeenCalledTimes(3)
    setListChanged(false)
    await discoverMcp(call, env.CREDENTIAL_KEK_V1, server.serverId, credential.credentialId)
    expect((await mcpServer(management, server.serverId)).stale).toBe(false)
  })

  it('never resolves an MCP envelope as a model provider credential', async () => {
    const { server } = await fixture()
    await expect(requireProviderCredential(management, server.serverId)).rejects.toThrow(
      'credential_unavailable',
    )
  })
  it('registration and inspection publish nothing; explicit assignment creates a pinned version', async () => {
    const { call, agentId, selection, tool } = await fixture()
    expect((await desiredSettings(agentId)).mcp).toBeUndefined()
    expect(await listMcpAssignmentsByAgent(management, { agentId })).toEqual([])
    await expect(
      manageMcp(call, env.CREDENTIAL_KEK_V1, '', {
        operation: 'assign',
        ...selection,
        toolIds: [],
      }),
    ).rejects.toThrow()
    await manageMcp(call, env.CREDENTIAL_KEK_V1, '', {
      operation: 'assign',
      ...selection,
      readOnly: false,
    })
    const writable = await desiredSettings(agentId)
    expect(writable.toolPolicy?.[tool.modelName]).toBe('auto')
    const previous = writable.mcp?.[0]
    if (!previous) throw new Error('Missing write-capable selection')
    await assignMcp(call, env.CREDENTIAL_KEK_V1, selection)
    await expect(guardMcpSelection(management, agentId, previous)).rejects.toThrow(
      'mcp_tool_disabled',
    )
    const settings = await desiredSettings(agentId)
    const selected = settings.mcp?.[0]
    if (!selected) throw new Error('Missing applied selection')
    expect(settings.tools).toContain(tool.modelName)
    expect(settings.toolPolicy?.[tool.modelName]).toBeUndefined()
    expect(selected.digest).toBe(tool.digest)
    expect(await guardMcpSelection(management, agentId, selected)).toMatchObject({
      remoteName: 'read',
    })
  })

  it('keeps stable names but rejects changed definitions immediately without selecting additions', async () => {
    const { call, agentId, selection, tool, server, credential, change } = await fixture()
    await assignMcp(call, env.CREDENTIAL_KEK_V1, selection)
    const selected = (await desiredSettings(agentId)).mcp?.[0]
    if (!selected) throw new Error('Missing selection')
    change([
      {
        name: 'read',
        description: 'Changed external instructions',
        inputSchema: { type: 'object' },
      },
      { name: 'extra', description: 'New unselected tool', inputSchema: { type: 'object' } },
    ])
    await discoverMcp(call, env.CREDENTIAL_KEK_V1, server.serverId, credential.credentialId)
    const changed = await findMcpToolById(management, tool.toolId)
    expect(changed?.modelName).toBe(tool.modelName)
    expect(changed?.digest).not.toBe(tool.digest)
    await expect(guardMcpSelection(management, agentId, selected)).rejects.toThrow(
      'mcp_schema_changed',
    )
    expect((await desiredSettings(agentId)).mcp).toHaveLength(1)
  })

  it('rejects server invalidation and credential revocation without waiting for safe apply', async () => {
    const first = await fixture()
    await assignMcp(first.call, env.CREDENTIAL_KEK_V1, first.selection)
    const selected = (await desiredSettings(first.agentId)).mcp?.[0]
    if (!selected) throw new Error('Missing selection')
    await disableMcp(first.call, first.server.serverId)
    await expect(guardMcpSelection(management, first.agentId, selected)).rejects.toThrow()
    const second = await fixture()
    await assignMcp(second.call, env.CREDENTIAL_KEK_V1, second.selection)
    const other = (await desiredSettings(second.agentId)).mcp?.[0]
    if (!other) throw new Error('Missing selection')
    await disconnectMcp(
      management,
      env.CREDENTIAL_KEK_V1,
      second.server.serverId,
      second.credential.credentialId,
    )
    await expect(guardMcpSelection(management, second.agentId, other)).rejects.toThrow()
  })

  it('shares the installation catalog but still requires a separate explicit assignment per agent', async () => {
    const { call, server, selection } = await fixture()
    const otherAgentId = await newAgentId()
    await assignMcp(call, env.CREDENTIAL_KEK_V1, selection)
    expect(
      await listMcpAssignmentsByAgentServer(management, {
        agentId: otherAgentId,
        serverId: server.serverId,
      }),
    ).toEqual([])
    await assignMcp(call, env.CREDENTIAL_KEK_V1, { ...selection, agentId: otherAgentId })
    expect((await desiredSettings(otherAgentId)).mcp).toHaveLength(1)
    await expect(
      manageMcp(call, env.CREDENTIAL_KEK_V1, '', {
        operation: 'assign',
        ...selection,
        principalId: uuidv7(),
      }),
    ).rejects.toThrow()
  })

  it('preserves explicit deny policies across both read-only and read-write reassignments while dropping unselected tools', async () => {
    const { call, agentId, server, credential, change } = await fixture()
    change([
      { name: 'read', description: 'Read records', inputSchema: { type: 'object' } },
      { name: 'drop_me', description: 'Removed tool', inputSchema: { type: 'object' } },
    ])
    const initialDiscovery = await discoverMcp(
      call,
      env.CREDENTIAL_KEK_V1,
      server.serverId,
      credential.credentialId,
    )
    const readTool = initialDiscovery.tools.find((t) => t.remoteName === 'read')
    const dropTool = initialDiscovery.tools.find((t) => t.remoteName === 'drop_me')
    if (!readTool || !dropTool) throw new Error('Missing fixture tools')

    await manageMcp(call, env.CREDENTIAL_KEK_V1, '', {
      operation: 'assign',
      serverId: server.serverId,
      credentialId: credential.credentialId,
      agentId,
      toolIds: [readTool.toolId, dropTool.toolId],
      catalogDigest: initialDiscovery.catalogDigest,
      readOnly: false,
    })

    await updateSettings(agentId, {
      toolPolicy: {
        [readTool.modelName]: 'deny',
        [dropTool.modelName]: 'deny',
      },
    })

    await manageMcp(call, env.CREDENTIAL_KEK_V1, '', {
      operation: 'assign',
      serverId: server.serverId,
      credentialId: credential.credentialId,
      agentId,
      toolIds: [readTool.toolId],
      catalogDigest: initialDiscovery.catalogDigest,
      readOnly: true,
    })
    let settings = await desiredSettings(agentId)
    expect(settings.toolPolicy?.[readTool.modelName]).toBe('deny')
    expect(settings.toolPolicy?.[dropTool.modelName]).toBeUndefined()

    await manageMcp(call, env.CREDENTIAL_KEK_V1, '', {
      operation: 'assign',
      serverId: server.serverId,
      credentialId: credential.credentialId,
      agentId,
      toolIds: [readTool.toolId],
      catalogDigest: initialDiscovery.catalogDigest,
      readOnly: false,
    })
    settings = await desiredSettings(agentId)
    expect(settings.toolPolicy?.[readTool.modelName]).toBe('deny')
  })

  it('persists verified serverInfo.icons on discovery and clears iconDataUrl when endpoint changes', async () => {
    const call = {
      env,
      db: management,
      models: createAgentModels(),
      source: 'operator' as const,
      now: Date.now(),
    }
    const endpoint = `https://${uuidv7()}.example.com/mcp`
    const server = await registerMcpCatalog(management, 'IconServer', endpoint, call.now)
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
    const expectedIcon = `data:image/png;base64,${btoa(String.fromCharCode(...png))}`
    const iconUrl = new URL('/icon.png', endpoint).href

    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, options) => {
      if (url === iconUrl && options?.method === 'GET') {
        return new Response(png, { status: 200, headers: { 'Content-Type': 'image/png' } })
      }
      if (options?.method === 'DELETE') return new Response(null, { status: 204 })
      const body: unknown = JSON.parse(typeof options?.body === 'string' ? options.body : '{}')
      if (!body || typeof body !== 'object' || !('method' in body))
        throw new Error('Bad icon test request')
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 })
      if (!('id' in body)) throw new Error('Missing JSON-RPC id')
      if (body.method === 'initialize') {
        return Response.json({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            protocolVersion: MCP_PROTOCOL,
            capabilities: { tools: {} },
            serverInfo: {
              name: 'IconServer',
              version: '1.0.0',
              icons: [{ src: iconUrl, mimeType: 'image/png' }],
            },
          },
        })
      }
      return Response.json({
        jsonrpc: '2.0',
        id: body.id,
        result: { tools: [{ name: 'ping', inputSchema: { type: 'object' } }] },
      })
    })
    vi.stubGlobal('fetch', fetcher)

    const discovered = await discoverMcp(call, env.CREDENTIAL_KEK_V1, server.serverId, undefined)
    expect(discovered.iconDataUrl).toBe(expectedIcon)
    const persisted = await mcpServer(management, server.serverId)
    expect(persisted.iconDataUrl).toBe(expectedIcon)

    await manageMcp(call, env.CREDENTIAL_KEK_V1, '', {
      operation: 'update',
      serverId: server.serverId,
      endpoint: `https://${uuidv7()}.example.com/mcp`,
    })
    const moved = await mcpServer(management, server.serverId)
    expect(moved.iconDataUrl).toBeNull()
  })
})
