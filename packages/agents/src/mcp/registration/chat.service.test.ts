import { env, exports } from 'cloudflare:workers'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { Agent } from '../../agent/agent.ts'
import { createAgentModels } from '../../control-plane/models.ts'
import { runBatch } from '../../lib/reylo.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { management, newAgentId } from '../../testing/management.ts'
import { modelResponse, rpcRejection, stopAgentObject } from '../../testing/rpc.ts'
import {
  insertMcpOauthTransactionWithStatus,
  insertMcpOauthTransactionWithStatusStatement,
  insertMcpRequestWithStatusStatement,
  listMcpAssignmentsByAgent,
  listMcpProposalsByRequest,
  listMcpRequestsBySourceAgent,
  updateCredentialStatus,
  updateMcpOauthTransactionStatus,
  updateMcpRequestExpiresAt,
  updateMcpRequestExpiresAtStatement,
  updateMcpServerRevision,
} from '../../testing/test-db.repository.ts'
import { manageMcpOAuth } from '../authorization/operations.service.ts'
import { mcpSecretInsert, putMcpBearer } from '../authorization/vault.service.ts'
import { MCP_PROTOCOL } from '../connection/transport.ts'
import { findMcpServerById, listMcpToolsByServer } from './catalog.repository.ts'
import {
  chatMcp,
  completeMcpRegistration,
  readMcpChatStatus,
  recoverMcpRegistrations,
} from './chat.service.ts'
import { parseMcpInstruction } from './chat-tool.ts'
import { rememberMcpIntent } from './intents.service.ts'
import { manageMcp } from './operations.service.ts'
import {
  findMcpRequestById,
  failInvalidMcpAttachment,
  failExpiredMcpRequests,
  listUnnotifiedMcpRequests,
  markMcpDeliveryAttempt,
  markMcpRequestNotified,
} from './requests.repository.ts'
import { listMcpServerCredentials } from '../authorization/vault.repository.ts'

const fixtureAgents: string[] = []

function callUrl(url: unknown): string {
  if (typeof url === 'string') return url
  if (url instanceof URL) return url.href
  if (url instanceof Request) return url.url
  return ''
}

async function fixture() {
  const agentId = await newAgentId()
  fixtureAgents.push(agentId)
  const call = {
    env,
    db: management,
    models: createAgentModels(),
    source: 'operator' as const,
    now: Date.now(),
  }
  const evidence = {
    sourceAgentId: agentId,
    conversationId: 'root',
    entryId: 1,
    submissionId: uuidv7(),
    createdAt: Date.now(),
  }
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, options) => {
    if (options?.method === 'DELETE') return new Response(null, { status: 204 })
    const value: unknown = JSON.parse(typeof options?.body === 'string' ? options.body : '{}')
    if (value && typeof value === 'object' && 'model' in value) return modelResponse()
    if (!value || typeof value !== 'object' || !('method' in value))
      throw new Error('Unexpected request')
    if (value.method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (!('id' in value)) throw new Error('Missing ID')
    return Response.json({
      jsonrpc: '2.0',
      id: value.id,
      result:
        value.method === 'initialize'
          ? {
              protocolVersion: MCP_PROTOCOL,
              serverInfo: { name: 'fixture', version: '1' },
              capabilities: { tools: {} },
            }
          : {
              tools: [
                {
                  name: 'read',
                  description: 'External description',
                  inputSchema: { type: 'object' },
                },
              ],
            },
    })
  })
  vi.stubGlobal('fetch', fetcher)
  return { call, evidence, fetcher }
}

afterEach(async () => {
  for (const agentId of fixtureAgents.splice(0)) await stopAgentObject(agentId)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each(['settings', 'chat'])('reuses the GitHub server registered first via %s', async (first) => {
  const { call, evidence } = await fixture()
  const endpoint = 'https://api.githubcopilot.com/mcp'
  const instruction = { operation: 'register', name: 'GitHub', endpoint } as const
  const settings = () =>
    manageMcp(call, env.CREDENTIAL_KEK_V1, '', { operation: 'add', name: 'GitHub', endpoint })
  const initial = first === 'settings' ? await settings() : undefined
  const intent = await rememberMcpIntent(management, evidence, instruction)
  await chatMcp(call, env.CREDENTIAL_KEK_V1, '', evidence, instruction, intent)
  const [request] = await listMcpRequestsBySourceAgent(management, {
    sourceAgentId: evidence.sourceAgentId,
  })
  if (!request?.serverId) throw new Error('Missing request')
  expect(initial ?? (await settings())).toMatchObject({
    serverId: request.serverId,
    endpoint: `${endpoint}/`,
  })
  await manageMcp(call, env.CREDENTIAL_KEK_V1, '', {
    operation: 'delete',
    serverId: request.serverId,
    expectedRevision: 1,
  })
})

it('asks for an unknown endpoint without searching or guessing, and consumes that intent once', async () => {
  const { call, evidence, fetcher } = await fixture()
  const instruction = { operation: 'register', name: uuidv7() } as const
  const intent = await rememberMcpIntent(management, evidence, instruction)
  expect(
    await chatMcp(call, env.CREDENTIAL_KEK_V1, '', evidence, instruction, intent),
  ).toMatchObject({ status: 'awaiting_endpoint' })
  expect(fetcher).not.toHaveBeenCalled()
  await expect(
    chatMcp(call, env.CREDENTIAL_KEK_V1, '', evidence, instruction, intent),
  ).rejects.toThrow()
  expect(
    await listMcpRequestsBySourceAgent(management, {
      sourceAgentId: evidence.sourceAgentId,
    }),
  ).toHaveLength(1)
})

it('requires exact intent, leaves OAuth or credential attachment unassigned, then consumes one explicit proposal confirmation', async () => {
  const { call, evidence } = await fixture()
  const instruction = {
    operation: 'register',
    name: uuidv7(),
    endpoint: `https://${uuidv7()}.example.com/mcp`,
  } as const
  await expect(chatMcp(call, env.CREDENTIAL_KEK_V1, '', evidence, instruction)).rejects.toThrow(
    'mcp_intent_required',
  )
  const intent = await rememberMcpIntent(management, evidence, instruction)
  await expect(
    chatMcp(
      call,
      env.CREDENTIAL_KEK_V1,
      '',
      evidence,
      { ...instruction, endpoint: 'https://other.example.com/mcp' },
      intent,
    ),
  ).rejects.toThrow('mcp_intent_required')
  await chatMcp(call, env.CREDENTIAL_KEK_V1, '', evidence, instruction, intent)
  const request = (
    await listMcpRequestsBySourceAgent(management, {
      sourceAgentId: evidence.sourceAgentId,
    })
  )[0]
  if (!request?.serverId) throw new Error('Missing request')
  const credential = await putMcpBearer(
    management,
    env.CREDENTIAL_KEK_V1,
    request.serverId,
    'fixture-secret',
  )
  await manageMcpOAuth(management, env.CREDENTIAL_KEK_V1, '', {
    operation: 'attach',
    requestId: request.requestId,
    credentialId: credential.credentialId,
  })
  await completeMcpRegistration(
    call,
    env.CREDENTIAL_KEK_V1,
    request.requestId,
    credential.credentialId,
  )
  expect(await listMcpAssignmentsByAgent(management, { agentId: evidence.sourceAgentId })).toEqual(
    [],
  )
  await readMcpChatStatus(management, evidence.sourceAgentId, evidence.conversationId, {
    operation: 'status',
  })
  const proposal = (
    await listMcpProposalsByRequest(management, { requestId: request.requestId })
  )[0]
  if (!proposal) throw new Error('Missing proposal')
  const ids: unknown = JSON.parse(proposal.toolIdsJson)
  if (!Array.isArray(ids) || typeof ids[0] !== 'string') throw new Error('Missing tool')
  const selection = {
    operation: 'assign',
    proposalId: proposal.proposalId,
    toolIds: [ids[0]],
    agentId: evidence.sourceAgentId,
  } as const
  const confirmation = { ...selection, toolIds: [...selection.toolIds] }
  await expect(chatMcp(call, env.CREDENTIAL_KEK_V1, '', evidence, confirmation)).rejects.toThrow(
    'mcp_intent_required',
  )
  const next = { ...evidence, entryId: 2, submissionId: uuidv7(), createdAt: Date.now() }
  const confirmed = await rememberMcpIntent(management, next, confirmation)
  await chatMcp(call, env.CREDENTIAL_KEK_V1, '', next, confirmation, confirmed)
  expect(
    await listMcpAssignmentsByAgent(management, { agentId: evidence.sourceAgentId }),
  ).toHaveLength(1)
  await expect(
    chatMcp(call, env.CREDENTIAL_KEK_V1, '', next, confirmation, confirmed),
  ).rejects.toThrow()
})

async function pendingRegistration() {
  const test = await fixture()
  const instruction = {
    operation: 'register',
    name: uuidv7(),
    endpoint: `https://${uuidv7()}.example.com/mcp`,
  } as const
  const intent = await rememberMcpIntent(management, test.evidence, instruction)
  await chatMcp(test.call, env.CREDENTIAL_KEK_V1, '', test.evidence, instruction, intent)
  const request = (
    await listMcpRequestsBySourceAgent(management, {
      sourceAgentId: test.evidence.sourceAgentId,
    })
  )[0]
  if (!request?.serverId) throw new Error('Missing registration')
  return { ...test, request, serverId: request.serverId }
}

it.each(['attach', 'oauth', 'loopback OAuth with pending discovery'])(
  'recovers completed %s authentication after the original permission expires without assigning',
  async (kind) => {
    const { call, evidence, fetcher, request, serverId } = await pendingRegistration()
    let credentialId: string
    let exchanges = 0
    const discovery = fetcher.getMockImplementation()
    if (kind === 'attach') {
      credentialId = (await putMcpBearer(management, env.CREDENTIAL_KEK_V1, serverId, 'attached'))
        .credentialId
      await manageMcpOAuth(management, env.CREDENTIAL_KEK_V1, '', {
        operation: 'attach',
        requestId: request.requestId,
        credentialId,
      })
      fetcher.mockRejectedValueOnce(new Error('discovery unavailable'))
      await expect(
        completeMcpRegistration(call, env.CREDENTIAL_KEK_V1, request.requestId, credentialId),
      ).rejects.toThrow()
    } else {
      const loopback = kind !== 'oauth'
      let unavailable = loopback
      const issuer = 'https://auth.example.com/'
      fetcher.mockImplementation(async (input, options) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith('/metadata'))
          return Response.json({
            resource: `https://${new URL(url).host}/mcp`,
            authorization_servers: [issuer],
          })
        if (url === 'https://auth.example.com/.well-known/oauth-authorization-server')
          return Response.json({
            issuer,
            authorization_endpoint: `${issuer}authorize`,
            token_endpoint: `${issuer}token`,
            code_challenge_methods_supported: ['S256'],
            response_types_supported: ['code'],
            token_endpoint_auth_methods_supported: ['none'],
            client_id_metadata_document_supported: true,
          })
        if (url === `${issuer}token`) {
          exchanges++
          return Response.json({
            access_token: 'completed',
            token_type: 'Bearer',
            expires_in: 3600,
          })
        }
        if (!new Headers(options?.headers).has('Authorization'))
          return new Response(null, {
            status: 401,
            headers: {
              'WWW-Authenticate': `Bearer resource_metadata="${new URL(url).origin}/metadata"`,
            },
          })
        if (unavailable) return new Response(null, { status: 503 })
        if (!discovery) throw new Error('Missing discovery fixture')
        return discovery(input, options)
      })
      const browserNonce = 'valid-owner-session-nonce-at-least-32-characters'
      const origin = 'https://ui.example.com'
      const loopbackRedirectUri = 'http://127.0.0.1:49152/auth/mcp/callback'
      if (loopback)
        await expect(
          exports.default.mcpAuth({
            operation: 'client-loopback',
            serverId,
            client: {
              issuer,
              clientId: 'loopback-fixture',
              method: 'none',
              redirectUri: loopbackRedirectUri,
              registration: 'preregistered',
            },
          }),
        ).resolves.toMatchObject({ registrationId: expect.any(String) })
      const auth = (input: unknown) =>
        loopback
          ? exports.default.mcpAuth(input)
          : manageMcpOAuth(management, env.CREDENTIAL_KEK_V1, origin, input)
      const started = await auth({
        ...(loopback
          ? { operation: 'begin-loopback', loopbackRedirectUri }
          : { operation: 'begin' }),
        requestId: request.requestId,
        serverId,
        browserNonce,
      })
      if (
        !started ||
        typeof started !== 'object' ||
        !('authorizationUrl' in started) ||
        typeof started.authorizationUrl !== 'string'
      )
        throw new Error('Missing authorization')
      const completed = await auth({
        ...(loopback
          ? { operation: 'complete-loopback', loopbackRedirectUri }
          : { operation: 'complete', issuer }),
        state: new URL(started.authorizationUrl).searchParams.get('state') ?? '',
        browserNonce,
        code: 'code',
      })
      expect(completed).toMatchObject({
        status: 'completed',
        requestId: request.requestId,
        ...(loopback ? { discovery: 'pending' } : {}),
      })
      if (
        !completed ||
        typeof completed !== 'object' ||
        !('credentialId' in completed) ||
        typeof completed.credentialId !== 'string'
      )
        throw new Error('Missing credential')
      credentialId = completed.credentialId
      if (loopback) {
        expect(await findMcpRequestById(management, request.requestId)).toMatchObject({
          status: 'ready_for_discovery',
          credentialId,
        })
        expect(await listMcpServerCredentials(management, serverId)).toMatchObject([
          { credentialId, status: 'active' },
        ])
        unavailable = false
      }
    }
    await updateMcpRequestExpiresAt(management, {
      requestId: request.requestId,
      expiresAt: Date.now() - 1,
    })
    await recoverMcpRegistrations(call, env.CREDENTIAL_KEK_V1)
    const recovered = await findMcpRequestById(management, request.requestId)
    expect(recovered).toMatchObject({ status: 'discovered', credentialId })
    expect(recovered?.notifiedAt).toBeTypeOf('number')
    await recoverMcpRegistrations(call, env.CREDENTIAL_KEK_V1)
    expect(exchanges).toBe(kind === 'attach' ? 0 : 1)
    expect(
      await listMcpAssignmentsByAgent(management, { agentId: evidence.sourceAgentId }),
    ).toEqual([])
    await expect(
      chatMcp(call, env.CREDENTIAL_KEK_V1, '', evidence, {
        operation: 'assign',
        agentId: evidence.sourceAgentId,
        toolIds: [],
      }),
    ).rejects.toThrow('mcp_intent_required')
  },
)

async function attachedRegistration() {
  const test = await pendingRegistration()
  const { credentialId } = await putMcpBearer(
    management,
    env.CREDENTIAL_KEK_V1,
    test.serverId,
    'attached',
  )
  const attach = { operation: 'attach', requestId: test.request.requestId, credentialId } as const
  return { ...test, attach, credentialId }
}

it.each(['update', 'select'])(
  'returns completed attachment when discovery status %s is unavailable',
  async (operation) => {
    const { call, request, fetcher, attach, credentialId, serverId } = await attachedRegistration()
    let failed = false
    fetcher.mockImplementationOnce(async () => {
      const prepare = management.prepare.bind(management)
      const spy = vi.spyOn(management, 'prepare').mockImplementation((sql) => {
        if (sql.trimStart().toLowerCase().startsWith(operation) && /\bmcp_requests\b/iu.test(sql)) {
          spy.mockRestore()
          failed = true
          throw new Error('discovery status unavailable')
        }
        return prepare(sql)
      })
      return new Response(null, { status: 503 })
    })
    await expect(exports.default.mcpAuth(attach)).resolves.toEqual({
      status: 'completed',
      requestId: request.requestId,
      credentialId,
      discovery: 'pending',
    })
    expect(failed).toBe(true)
    expect(await findMcpRequestById(management, request.requestId)).toMatchObject({
      status: 'ready_for_discovery',
      credentialId,
    })
    expect(await listMcpServerCredentials(management, serverId)).toMatchObject([
      { status: 'active', credentialId },
    ])
    vi.spyOn(Agent.prototype, 'mcpRegistrationNotice').mockResolvedValue(undefined)
    await recoverMcpRegistrations(call, env.CREDENTIAL_KEK_V1)
    expect(await findMcpRequestById(management, request.requestId)).toMatchObject({
      status: 'discovered',
      credentialId,
      notifiedAt: expect.any(Number),
    })
  },
)

it('gives the same answer when an attachment is repeated, but not for another credential', async () => {
  const { attach, serverId } = await attachedRegistration()
  const manage = (input: unknown) => manageMcpOAuth(management, env.CREDENTIAL_KEK_V1, '', input)
  const first = await manage(attach)
  expect(await manage(attach)).toEqual(first)
  const other = await putMcpBearer(management, env.CREDENTIAL_KEK_V1, serverId, 'other')
  await expect(manage({ ...attach, credentialId: other.credentialId })).rejects.toThrow(
    'mcp_registration_expired',
  )
})

it.each([401, 403, 503])(
  'settles rejected discovery but retries transient HTTP %i',
  async (status) => {
    const {
      call,
      request,
      fetcher,
      attach,
      serverId: attachServerId,
    } = await attachedRegistration()
    await manageMcpOAuth(management, env.CREDENTIAL_KEK_V1, '', attach)
    fetcher.mockClear().mockResolvedValue(new Response(null, { status }))
    const notice = vi.spyOn(Agent.prototype, 'mcpRegistrationNotice').mockResolvedValue(undefined)
    await recoverMcpRegistrations(call, env.CREDENTIAL_KEK_V1)
    await recoverMcpRegistrations(call, env.CREDENTIAL_KEK_V1)
    expect(await findMcpRequestById(management, request.requestId)).toMatchObject({
      status: status === 503 ? 'ready_for_discovery' : 'failed',
    })
    const server = await findMcpServerById(management, attachServerId)
    expect(fetcher.mock.calls.filter(([url]) => url === server?.endpoint)).toHaveLength(
      status === 503 ? 2 : 1,
    )
    expect(notice.mock.calls.filter(([id]) => id === request.requestId)).toHaveLength(
      status === 503 ? 0 : 1,
    )
  },
)

it.each(['registration', 'failed registration', 'private RPC'])(
  'preserves the catalog when in-flight discovery loses the credential (%s)',
  async (path) => {
    const { call, request, fetcher, attach, credentialId, serverId } = await attachedRegistration()
    if (path !== 'private RPC') await manageMcpOAuth(management, env.CREDENTIAL_KEK_V1, '', attach)
    const before = await findMcpServerById(management, serverId)
    const tools = await listMcpToolsByServer(management, serverId)
    expect(tools).toHaveLength(1)
    const original = fetcher.getMockImplementation()
    if (!original) throw new Error('Missing discovery fixture')
    fetcher.mockImplementation(async (input, options) => {
      if (typeof options?.body === 'string' && options.body.includes('tools/list')) {
        await updateCredentialStatus(management, { credentialId, status: 'revoked' })
        if (path === 'failed registration')
          await failInvalidMcpAttachment(management, request.requestId)
        const rpc: { id: number } = JSON.parse(options.body)
        return Response.json({ jsonrpc: '2.0', id: rpc.id, result: { tools: [] } })
      }
      return original(input, options)
    })
    const rejection = rpcRejection(
      path === 'private RPC'
        ? exports.default.mcpManage({ operation: 'discover', serverId, credentialId })
        : completeMcpRegistration(call, env.CREDENTIAL_KEK_V1, request.requestId, credentialId),
    )
    expect(await rejection).toContain(
      path === 'private RPC' ? 'mcp_commit_authorized' : 'mcp_registration_changed',
    )
    expect(await findMcpRequestById(management, request.requestId)).toMatchObject({
      status:
        path === 'private RPC'
          ? 'awaiting_owner_auth'
          : path === 'failed registration'
            ? 'failed'
            : 'ready_for_discovery',
    })
    expect(await findMcpServerById(management, serverId)).toEqual(before)
    expect(await listMcpToolsByServer(management, serverId)).toEqual(tools)
    expect(await listMcpServerCredentials(management, serverId)).toMatchObject([
      { credentialId, status: 'revoked' },
    ])
  },
)

it('returns the expired registration without publishing or offering a connection link after late initial inspection', async () => {
  const { call, evidence, fetcher } = await fixture()
  const input = {
    operation: 'register',
    name: uuidv7(),
    endpoint: `https://${uuidv7()}.example.com/mcp`,
  } as const
  const intent = await rememberMcpIntent(management, evidence, input)
  const original = fetcher.getMockImplementation()
  if (!original) throw new Error('Missing discovery fixture')
  const inspected = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  fetcher.mockImplementation(async (url, options) => {
    if (typeof options?.body === 'string' && options.body.includes('tools/list')) {
      inspected.resolve()
      await resume.promise
    }
    return original(url, options)
  })
  const registering = chatMcp(
    call,
    env.CREDENTIAL_KEK_V1,
    'https://ui.example.com',
    evidence,
    input,
    intent,
  )
  await inspected.promise
  const [request] = await listMcpRequestsBySourceAgent(management, {
    sourceAgentId: evidence.sourceAgentId,
  })
  if (!request?.serverId) throw new Error('Missing request')
  const before = await findMcpServerById(management, request.serverId)
  await updateMcpRequestExpiresAt(management, {
    requestId: request.requestId,
    expiresAt: Date.now() - 1,
  })
  await failExpiredMcpRequests(management, Date.now())
  resume.resolve()
  expect(await registering).toEqual({
    requestId: request.requestId,
    serverId: request.serverId,
    status: 'failed',
    assigned: false,
  })
  expect(await findMcpServerById(management, request.serverId)).toEqual(before)
  expect(await listMcpToolsByServer(management, request.serverId)).toEqual([])
})

it.each([true, false])(
  'keeps the authentication result when immediate notice failure is %s',
  async (fails) => {
    const { call, request, fetcher, attach, credentialId, serverId } = await attachedRegistration()
    const server = await findMcpServerById(management, serverId)
    if (!server) throw new Error('Missing server')
    const notice = vi.spyOn(Agent.prototype, 'mcpRegistrationNotice').mockResolvedValue(undefined)
    if (fails) notice.mockRejectedValueOnce(new Error('unavailable'))
    await expect(exports.default.mcpAuth(attach)).resolves.toMatchObject({
      credentialId,
      status: 'completed',
      discovery: 'discovered',
    })
    expect(await findMcpRequestById(management, request.requestId)).toMatchObject({
      status: 'discovered',
      notifiedAt: fails ? null : expect.any(Number),
    })
    fetcher.mockClear()
    await recoverMcpRegistrations(call, env.CREDENTIAL_KEK_V1)
    expect(fetcher.mock.calls.some(([url]) => url === server.endpoint)).toBe(false)
    expect(notice.mock.calls.filter(([id]) => id === request.requestId)).toHaveLength(fails ? 2 : 1)
    expect(await findMcpRequestById(management, request.requestId)).toMatchObject({
      notifiedAt: expect.any(Number),
    })
  },
)

it('does not revive expired unconsumed start or attachment permission with an existing credential', async () => {
  const { call, fetcher, request, serverId } = await pendingRegistration()
  const { credentialId } = await putMcpBearer(
    management,
    env.CREDENTIAL_KEK_V1,
    serverId,
    'existing',
  )
  await updateMcpRequestExpiresAt(management, {
    requestId: request.requestId,
    expiresAt: Date.now() - 1,
  })
  fetcher.mockClear()
  await expect(
    manageMcpOAuth(management, env.CREDENTIAL_KEK_V1, '', {
      operation: 'attach',
      requestId: request.requestId,
      credentialId,
    }),
  ).rejects.toThrow('mcp_registration_expired')
  await expect(
    manageMcpOAuth(management, env.CREDENTIAL_KEK_V1, 'https://ui.example.com', {
      operation: 'begin',
      requestId: request.requestId,
      serverId,
      browserNonce: 'valid-owner-session-nonce-at-least-32-characters',
    }),
  ).rejects.toThrow('mcp_registration_expired')
  await expect(
    completeMcpRegistration(call, env.CREDENTIAL_KEK_V1, request.requestId, credentialId),
  ).rejects.toThrow('mcp_registration_expired')
  await recoverMcpRegistrations(call, env.CREDENTIAL_KEK_V1)
  expect(fetcher).not.toHaveBeenCalled()
  expect(await findMcpRequestById(management, request.requestId)).toMatchObject({
    status: 'failed',
  })
})

it.each(['server', 'credential'])(
  'checks the live %s before recovering a completed attachment',
  async (changed) => {
    const { call, fetcher, request, serverId } = await pendingRegistration()
    const { credentialId } = await putMcpBearer(
      management,
      env.CREDENTIAL_KEK_V1,
      serverId,
      'existing',
    )
    await manageMcpOAuth(management, env.CREDENTIAL_KEK_V1, '', {
      operation: 'attach',
      requestId: request.requestId,
      credentialId,
    })
    await updateMcpRequestExpiresAt(management, {
      requestId: request.requestId,
      expiresAt: Date.now() - 1,
    })
    if (changed === 'server') await updateMcpServerRevision(management, { serverId, revision: 2 })
    else await updateCredentialStatus(management, { credentialId, status: 'revoked' })
    fetcher.mockClear()
    await expect(
      completeMcpRegistration(call, env.CREDENTIAL_KEK_V1, request.requestId, credentialId),
    ).rejects.toThrow()
    expect(fetcher).not.toHaveBeenCalled()
    await recoverMcpRegistrations(call, env.CREDENTIAL_KEK_V1)
    expect(await findMcpRequestById(management, request.requestId)).toMatchObject({
      status: 'failed',
      notifiedAt: expect.any(Number),
    })
  },
)

it('notifies a failed registration when its attached unrefreshable token expires before discovery', async () => {
  const { call, request, serverId, fetcher } = await pendingRegistration()
  const server = await findMcpServerById(management, serverId)
  if (!server) throw new Error('Missing server')
  const expiresAt = Date.now() + 60_000
  const issuer = 'https://auth.example.com/'
  const token = {
    kind: 'mcp_oauth',
    serverId,
    serverRevision: server.revision,
    endpoint: server.endpoint,
    access: 'short-lived',
    expiresAt,
    scope: 'read',
    resource: server.endpoint,
    issuer,
    tokenEndpoint: `${issuer}token`,
    client: {
      issuer,
      clientId: 'fixture',
      method: 'none',
      redirectUri: 'https://ui.example.com/callback',
      registration: 'preregistered',
    },
  }
  const envelope = await mcpSecretInsert(
    management,
    env.CREDENTIAL_KEK_V1,
    serverId,
    'mcp_oauth',
    JSON.stringify(token),
    Date.now(),
    expiresAt,
  )
  await runBatch(management, [envelope.statement])
  await manageMcpOAuth(management, env.CREDENTIAL_KEK_V1, '', {
    operation: 'attach',
    requestId: request.requestId,
    credentialId: envelope.credentialId,
  })
  vi.spyOn(Date, 'now').mockReturnValue(expiresAt)
  fetcher.mockClear()
  await recoverMcpRegistrations(call, env.CREDENTIAL_KEK_V1)
  expect(await findMcpRequestById(management, request.requestId)).toMatchObject({
    status: 'failed',
    notifiedAt: expect.any(Number),
  })
  expect(fetcher.mock.calls.some(([url]) => url === server.endpoint)).toBe(false)
})

function completedTransaction(
  request: {
    requestId: string
    serverId: string | null
    serverRevision: number | null
    expiresAt: number
    createdAt: number
  },
  credentialId: string,
) {
  if (!request.serverId || request.serverRevision === null) throw new Error('Missing server')
  return {
    requestId: request.requestId,
    transactionId: uuidv7(),
    serverId: request.serverId,
    serverRevision: request.serverRevision,
    stateDigest: uuidv7(),
    browserDigest: uuidv7(),
    bindingJson: '{}',
    verifierId: uuidv7(),
    status: 'completed',
    credentialId,
    expiresAt: request.expiresAt,
    createdAt: request.createdAt,
  }
}

it.each(['pending', 'exchanging'])(
  'retains a %s OAuth attempt past request expiry despite an earlier denial',
  async (status) => {
    const { call, request, serverId } = await pendingRegistration()
    const { credentialId } = await putMcpBearer(
      management,
      env.CREDENTIAL_KEK_V1,
      serverId,
      'completed',
    )
    const denied = completedTransaction(request, credentialId)
    const live = completedTransaction(request, credentialId)
    await runBatch(management, [
      updateMcpRequestExpiresAtStatement(management, {
        requestId: request.requestId,
        expiresAt: Date.now() - 1,
      }),
      insertMcpOauthTransactionWithStatusStatement(management, {
        ...denied,
        status: 'denied',
        credentialId: null,
      }),
      insertMcpOauthTransactionWithStatusStatement(management, {
        ...live,
        status,
        credentialId: null,
      }),
    ])
    await recoverMcpRegistrations(call, env.CREDENTIAL_KEK_V1)
    expect(await findMcpRequestById(management, request.requestId)).toMatchObject({
      status: 'awaiting_owner_auth',
    })
    await updateMcpOauthTransactionStatus(management, {
      transactionId: live.transactionId,
      status: 'completed',
      credentialId,
    })
    await recoverMcpRegistrations(call, env.CREDENTIAL_KEK_V1)
    expect(await findMcpRequestById(management, request.requestId)).toMatchObject({
      status: 'discovered',
      credentialId,
    })
  },
)

it.each(['expired', 'wrong revision'])(
  'does not let a %s transaction protect expired registration',
  async (reason) => {
    const { call, request } = await pendingRegistration()
    const tx = completedTransaction(request, uuidv7())
    await runBatch(management, [
      updateMcpRequestExpiresAtStatement(management, {
        requestId: request.requestId,
        expiresAt: Date.now() - 1,
      }),
      insertMcpOauthTransactionWithStatusStatement(management, {
        ...tx,
        status: 'pending',
        credentialId: null,
        ...(reason === 'expired'
          ? { expiresAt: Date.now() - 1 }
          : { serverRevision: tx.serverRevision + 1 }),
      }),
    ])
    await recoverMcpRegistrations(call, env.CREDENTIAL_KEK_V1)
    expect(await findMcpRequestById(management, request.requestId)).toMatchObject({
      status: 'failed',
    })
  },
)

it('reaches new notices even when an entire earlier batch keeps failing delivery', async () => {
  const { request } = await pendingRegistration()
  const rows = Array.from({ length: 101 }, (_, index) => ({
    ...request,
    requestId: uuidv7(),
    entryId: index + 2,
    status: 'failed',
  }))
  await runBatch(
    management,
    rows.map((row) => insertMcpRequestWithStatusStatement(management, row)),
  )
  const before = await listUnnotifiedMcpRequests(management)
  expect(before).toHaveLength(100)
  for (const row of before) await markMcpDeliveryAttempt(management, row.requestId, Date.now())
  const next = (await listUnnotifiedMcpRequests(management))[0]
  expect(next).toBeDefined()
  expect(before.some((row) => row.requestId === next?.requestId)).toBe(false)
  for (const row of rows) await markMcpRequestNotified(management, row.requestId, Date.now())
}, 30_000)

it('recovers all 101 expired completed OAuth requests across bounded batches without exchange or assignment', async () => {
  const { call, evidence, request, serverId, fetcher } = await pendingRegistration()
  const notice = vi.fn<(requestId: string) => Promise<void>>().mockResolvedValue()
  vi.spyOn(Agent.prototype, 'mcpRegistrationNotice').mockImplementation(notice)
  const { credentialId } = await putMcpBearer(
    management,
    env.CREDENTIAL_KEK_V1,
    serverId,
    'completed',
  )
  const requests = Array.from({ length: 101 }, (_, index) => ({
    ...request,
    requestId: index === 0 ? request.requestId : uuidv7(),
    entryId: index + 1,
    expiresAt: Date.now() - 1,
  }))
  await runBatch(management, [
    updateMcpRequestExpiresAtStatement(management, {
      requestId: request.requestId,
      expiresAt: Date.now() - 1,
    }),
    ...requests.slice(1).map((row) => insertMcpRequestWithStatusStatement(management, row)),
    ...requests.map((row) =>
      insertMcpOauthTransactionWithStatusStatement(
        management,
        completedTransaction(row, credentialId),
      ),
    ),
  ])
  fetcher.mockClear()
  await recoverMcpRegistrations(call, env.CREDENTIAL_KEK_V1)
  const first = await listMcpRequestsBySourceAgent(management, {
    sourceAgentId: evidence.sourceAgentId,
  })
  expect(first.filter((row) => row.status === 'awaiting_owner_auth')).toHaveLength(1)
  expect(
    first.filter((row) => ['ready_for_discovery', 'discovered'].includes(row.status)),
  ).toHaveLength(100)
  await recoverMcpRegistrations(call, env.CREDENTIAL_KEK_V1)
  const recovered = await listMcpRequestsBySourceAgent(management, {
    sourceAgentId: evidence.sourceAgentId,
  })
  expect(recovered).toHaveLength(101)
  expect(notice.mock.calls.map(([requestId]) => requestId).sort()).toEqual(
    requests.map((row) => row.requestId).sort(),
  )
  expect(
    recovered.every((row) => row.status === 'discovered' && row.credentialId === credentialId),
  ).toBe(true)
  const server = await findMcpServerById(management, serverId)
  expect(fetcher.mock.calls.length).toBeGreaterThan(0)
  expect(
    fetcher.mock.calls.filter(([url]) => callUrl(url) === server?.endpoint).length,
  ).toBeGreaterThan(0)
  expect(
    fetcher.mock.calls.every(
      ([url]) => callUrl(url) === server?.endpoint || callUrl(url).endsWith('/responses'),
    ),
  ).toBe(true)
  expect(await listMcpAssignmentsByAgent(management, { agentId: evidence.sourceAgentId })).toEqual(
    [],
  )
}, 30_000)

it('keeps OAuth completion committed between the terminal read and expiry sweep recoverable', async () => {
  const { call, evidence, request, serverId, fetcher } = await pendingRegistration()
  const { credentialId } = await putMcpBearer(
    management,
    env.CREDENTIAL_KEK_V1,
    serverId,
    'completed',
  )
  await updateMcpRequestExpiresAt(management, {
    requestId: request.requestId,
    expiresAt: Date.now() - 1,
  })
  const transaction = completedTransaction(request, credentialId)
  await insertMcpOauthTransactionWithStatus(management, {
    ...transaction,
    status: 'exchanging',
    credentialId: null,
  })
  const prepare = env.MANAGEMENT_DB.prepare.bind(env.MANAGEMENT_DB)
  let completed = false
  const spy = vi.spyOn(env.MANAGEMENT_DB, 'prepare').mockImplementation((query) => {
    const statement = prepare(query)
    if (!/\bselect\b/i.test(query) || !/\bfrom\s+mcp_oauth_transactions\b/i.test(query))
      return statement
    spy.mockRestore()
    const bind = statement.bind.bind(statement)
    vi.spyOn(statement, 'bind').mockImplementation((...values) => {
      const bound = bind(...values)
      const all = bound.all.bind(bound)
      vi.spyOn(bound, 'all').mockImplementation(async <T = Record<string, unknown>>() => {
        const result = await all<T>()
        await updateMcpOauthTransactionStatus(management, {
          transactionId: transaction.transactionId,
          status: 'completed',
          credentialId,
        })
        completed = true
        return result
      })
      return bound
    })
    return statement
  })
  fetcher.mockClear()
  await recoverMcpRegistrations(call, env.CREDENTIAL_KEK_V1)
  expect(completed).toBe(true)
  expect(await findMcpRequestById(management, request.requestId)).toMatchObject({
    status: 'awaiting_owner_auth',
  })
  expect(fetcher).not.toHaveBeenCalled()
  await recoverMcpRegistrations(call, env.CREDENTIAL_KEK_V1)
  expect(await findMcpRequestById(management, request.requestId)).toMatchObject({
    status: 'discovered',
    credentialId,
  })
  const server = await findMcpServerById(management, serverId)
  expect(fetcher.mock.calls.length).toBeGreaterThan(0)
  expect(
    fetcher.mock.calls.filter(([url]) => callUrl(url) === server?.endpoint).length,
  ).toBeGreaterThan(0)
  expect(
    fetcher.mock.calls.every(
      ([url]) => callUrl(url) === server?.endpoint || callUrl(url).endsWith('/responses'),
    ),
  ).toBe(true)
  expect(await listMcpAssignmentsByAgent(management, { agentId: evidence.sourceAgentId })).toEqual(
    [],
  )
})

it('matches the endpoint the model copies from the operator before normalization', async () => {
  const { call, evidence } = await fixture()
  const name = uuidv7()
  const typed = `https://${uuidv7().toUpperCase()}.example.com`
  const instruction = parseMcpInstruction(`/mcp register ${name} ${typed}`)
  if (instruction?.operation !== 'register') throw new Error('Missing instruction')
  expect(instruction.endpoint).not.toBe(typed)
  const intent = await rememberMcpIntent(management, evidence, instruction)
  const asTyped = { operation: 'register', name, endpoint: typed } as const
  await expect(
    chatMcp(
      call,
      env.CREDENTIAL_KEK_V1,
      '',
      evidence,
      { ...asTyped, endpoint: 'not a url' },
      intent,
    ),
  ).rejects.toThrow('mcp_intent_required')
  await chatMcp(call, env.CREDENTIAL_KEK_V1, '', evidence, asTyped, intent)
  const [request] = await listMcpRequestsBySourceAgent(management, {
    sourceAgentId: evidence.sourceAgentId,
  })
  expect(request?.serverId).toBeTruthy()
  if (!request?.serverId) throw new Error('Missing request')
  expect((await findMcpServerById(management, request.serverId))?.endpoint).toBe(
    instruction.endpoint,
  )
})
