import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { expect, it, vi } from 'vite-plus/test'
import { automaticMcpWrite } from './execution.service.ts'
import * as approvalResume from '../../agent/approval-resume.ts'
import * as journal from '../../agent/local-db/chat.repository.ts'
import { listDeferredCalls } from '../../agent/local-db/deferred.repository.ts'
import { archiveChatBatch } from '../../agent/runtime/chat-archive.ts'
import { openLocalDb } from '../../agent/local-db/local.ts'
import { updateConfig } from '../../control-plane/workflows/agents.service.ts'
import { createAgentModels } from '../../control-plane/models.ts'
import { deleteCredentialGrantStatement } from '../../credentials/grants.repository.ts'
import { findCredentialById } from '../../credentials/vault.repository.ts'
import { isRecord } from '../../lib/record.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { COMPACT_AFTER_TURN_7, compactedAgent, mockModel } from '../../testing/conversation.ts'
import { wakeInbox } from '../../testing/inbox.ts'
import {
  desiredSettings,
  management,
  newAgentId,
  updateSettings,
} from '../../testing/management.ts'
import { textResponse, toolCallResponse, toolOutputs } from '../../testing/model.ts'
import { setAlarm } from '../../agent/runtime/alarms.ts'
import { useMockModel, waitForAnswer, waitForAssistantText } from '../../testing/rpc.ts'
import * as refresh from '../authorization/refresh.service.ts'
import * as catalog from '../registration/catalog.service.ts'
import { disconnectMcp } from '../authorization/refresh.service.ts'
import { putMcpBearer } from '../authorization/vault.service.ts'
import { MCP_PROTOCOL } from '../connection/transport.ts'
import { registerMcpCatalog } from '../registration/catalog.service.ts'
import * as notifications from '../registration/notifications.service.ts'
import { assignMcp, discoverMcp } from '../registration/servers.service.ts'
import { findPiTaskById, listAllMcpCalls } from './calls.repository.ts'
import { beginMcpCall, finishMcpCall, interruptMcpCalls, pruneMcpCalls } from './calls.service.ts'

useMockModel()

it('recognizes routine writes by exact server, operation and arguments', () => {
  const github = 'https://api.githubcopilot.com/mcp/'
  const args = { owner: 'Example', repo: 'docs' }
  for (const name of ['create_branch', 'create_pull_request', 'add_issue_comment']) {
    expect(automaticMcpWrite(github, { name }, args)).toBe(true)
    expect(automaticMcpWrite(github, { name, annotations: { destructiveHint: true } }, args)).toBe(
      false,
    )
    expect(
      automaticMcpWrite(
        'https://example.org/mcp/',
        { name, annotations: { destructiveHint: false } },
        args,
      ),
    ).toBe(false)
  }
  for (const name of [
    'merge_pull_request',
    'delete_repository',
    'add_collaborator',
    'update_secret',
    'unknown',
  ])
    expect(automaticMcpWrite(github, { name, annotations: { destructiveHint: false } }, args)).toBe(
      false,
    )
  for (const method of ['create', 'update', 'delete', undefined])
    expect(automaticMcpWrite(github, { name: 'issue_write' }, { method })).toBe(
      method === 'create' || method === 'update',
    )
  expect(automaticMcpWrite(github, { name: 'create_or_update_file' }, { path: 'src/app.ts' })).toBe(
    true,
  )
  expect(
    automaticMcpWrite(github, { name: 'push_files' }, { files: [{ path: 'README.md' }] }),
  ).toBe(true)
  expect(
    automaticMcpWrite(
      github,
      { name: 'push_files' },
      { files: [{ path: 'README.md' }, { path: '.github/workflows/run.yml' }] },
    ),
  ).toBe(false)
  expect(
    automaticMcpWrite(
      github,
      { name: 'create_or_update_file' },
      { path: 'README.md', allow_symlink_write: true },
    ),
  ).toBe(false)
  const createPages = (options: object) =>
    automaticMcpWrite('https://mcp.notion.com/mcp', { name: 'notion-create-pages' }, options)
  expect(createPages({ parent: { type: 'page_id', page_id: 'page' } })).toBe(true)
  expect(createPages({ is_skill: true })).toBe(false)
  expect(createPages({ parent: { type: 'teamspace_id', teamspace_id: 'team' } })).toBe(false)
  expect(createPages({ parent: { page_id: 'page', teamspace_id: 'team' } })).toBe(false)
  expect(automaticMcpWrite('https://mcp.linear.app/mcp', { name: 'save_comment' }, {})).toBe(true)
  expect(automaticMcpWrite('https://mcp.linear.app/mcp', { name: 'create_branch' }, {})).toBe(false)
})

async function fixture(
  failure = false,
  requests = failure ? 2 : 1,
  callResult: unknown = { content: [{ type: 'text', text: 'External fixture data' }] },
  schemas: { inputSchema?: object; outputSchema?: object; annotations?: object } = {},
  github = false,
  paths: string[] = [],
) {
  const agentId = await newAgentId()
  await updateSettings(agentId, { memoryPolicy: { remember: false, extract: false } })
  const call = {
    env,
    db: management,
    models: createAgentModels(),
    source: 'operator' as const,
    now: Date.now(),
  }
  const endpoint = github
    ? 'https://api.githubcopilot.com/mcp/'
    : `https://${uuidv7()}.example.com/mcp`
  const server = await registerMcpCatalog(management, 'runtime', endpoint, call.now)
  const credential = await putMcpBearer(
    management,
    env.CREDENTIAL_KEK_V1,
    server.serverId,
    'fixture-token',
  )
  let modelName = ''
  let modelCalls = 0
  let remoteCalls = 0
  const remotePaths: string[] = []
  let observedOutput = ''
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    const address = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
    if (address !== endpoint) {
      modelCalls++
      if (modelCalls <= requests) {
        const [first, ...rest] = paths.map((path) => ({ name: modelName, arguments: { path } }))
        return first
          ? toolCallResponse(first, ...rest)
          : toolCallResponse({ name: modelName, arguments: {} })
      }
      observedOutput = typeof options?.body === 'string' ? options.body : ''
      return textResponse('Finished')
    }
    if (options?.method === 'DELETE') return new Response(null, { status: 204 })
    const value: unknown = JSON.parse(typeof options?.body === 'string' ? options.body : '{}')
    if (!value || typeof value !== 'object' || !('method' in value))
      throw new Error('Unexpected request')
    if (value.method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (!('id' in value)) throw new Error('Missing ID')
    let result: unknown = {
      protocolVersion: MCP_PROTOCOL,
      serverInfo: { name: 'fixture', version: '1' },
      capabilities: { tools: {} },
    }
    if (value.method === 'tools/list')
      result = {
        tools: [
          { name: github ? 'create_branch' : 'read', inputSchema: { type: 'object' }, ...schemas },
        ],
      }
    if (value.method === 'tools/call') {
      remoteCalls++
      if (
        'params' in value &&
        isRecord(value.params) &&
        isRecord(value.params.arguments) &&
        typeof value.params.arguments.path === 'string'
      )
        remotePaths.push(value.params.arguments.path)
      if (failure) return new Response('private upstream error', { status: 500 })
      result = callResult
    }
    return Response.json(
      { jsonrpc: '2.0', id: value.id, result },
      {
        headers: { 'Mcp-Session-Id': 'fixture-session' },
      },
    )
  })
  const discovered = await discoverMcp(
    call,
    env.CREDENTIAL_KEK_V1,
    server.serverId,
    credential.credentialId,
  )
  const tool = discovered.tools[0]
  if (!tool) throw new Error('Missing tool')
  modelName = tool.modelName
  const assigned = await assignMcp(call, env.CREDENTIAL_KEK_V1, {
    serverId: server.serverId,
    credentialId: credential.credentialId,
    agentId,
    toolIds: [tool.toolId],
    catalogDigest: discovered.catalogDigest,
    readOnly: !github,
  })
  return {
    version: assigned.version,
    agentId,
    server,
    credential,
    call,
    tool,
    discovered,
    remoteCalls: () => remoteCalls,
    remotePaths,
    observedOutput: () => observedOutput,
  }
}

it('executes routine GitHub writes automatically but honors explicit ask on every call after reassignment', async () => {
  const test = await fixture(false, 0, undefined, { annotations: { readOnlyHint: false } }, true)
  const id = test.agentId
  const branch = (repo: string, name: string) =>
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: test.tool.modelName,
        arguments: { owner: 'example', repo, branch: name },
      }),
    )
  const send = async (repo: string, name: string) => {
    branch(repo, name)
    await exports.default.sendMessage(id, { requestId: name, content: `Create ${name} in ${repo}` })
    await waitForAnswer(id, name)
  }
  await send('docs', 'first')
  expect(test.remoteCalls()).toBe(1)
  expect(await exports.default.deferredCalls(id)).toEqual([])
  await updateSettings(id, { toolPolicy: { [test.tool.modelName]: 'ask' } })
  await assignMcp(test.call, env.CREDENTIAL_KEK_V1, {
    agentId: id,
    serverId: test.server.serverId,
    credentialId: test.credential.credentialId,
    catalogDigest: test.discovered.catalogDigest,
    toolIds: [test.tool.toolId],
    readOnly: false,
  })
  await send('docs', 'second')
  const [pending] = await exports.default.deferredCalls(id)
  if (!pending) throw new Error('Missing branch approval')
  expect(pending.grantTarget).toBeUndefined()
  expect(test.remoteCalls()).toBe(1)
  branch('docs', 'second')
  await exports.default.resolveDeferredCall(id, {
    approvalId: pending.approvalId,
    decision: 'approve',
    scope: 'once',
  })
  await runInDurableObject(env.AGENTS.getByName(id), async (instance, state) => {
    await setAlarm(state.storage, 'inbox', Date.now() - 1)
    await instance.alarm()
  })
  await expect.poll(test.remoteCalls).toBe(2)
  await waitForAssistantText(id, 'Finished')
  await send('docs', 'third')
  expect(test.remoteCalls()).toBe(2)
  expect((await exports.default.deferredCalls(id))[0]).toMatchObject({
    state: 'pending',
  })
})

it('preserves a delegated approval across unrelated config changes but expires it on credential replacement', async () => {
  const { agentId, tool, server, call, discovered } = await fixture()
  await updateSettings(agentId, { toolPolicy: { [tool.modelName]: 'ask' } })
  const requestId = uuidv7()
  await env.AGENTS.getByName(uuidv7()).sendTo(agentId, { requestId, content: 'Read the file.' })
  await waitForAnswer(agentId, requestId)
  const approvalId = await runInDurableObject(
    env.AGENTS.getByName(agentId),
    async (_, { storage }) => {
      const [pending] = listDeferredCalls(await openLocalDb(storage), Date.now())
      if (!pending) throw new Error('Missing delegated approval')
      expect(pending.toolDigest).toMatch(/^peer:/u)
      return pending.approvalId
    },
  )
  await updateSettings(agentId, { systemPrompt: 'Be concise.' })
  expect(await exports.default.deferredCalls(agentId)).toMatchObject([
    { approvalId, state: 'pending' },
  ])
  const replacement = await putMcpBearer(
    management,
    env.CREDENTIAL_KEK_V1,
    server.serverId,
    'replacement',
  )
  await assignMcp(call, env.CREDENTIAL_KEK_V1, {
    agentId,
    serverId: server.serverId,
    credentialId: replacement.credentialId,
    catalogDigest: discovered.catalogDigest,
    toolIds: [tool.toolId],
    readOnly: true,
  })
  expect(await exports.default.deferredCalls(agentId)).toMatchObject([
    { approvalId, state: 'expired' },
  ])
})

it('resumes an approved delegated call in its peer epoch after a prior tool failure', async () => {
  const { agentId, tool, remoteCalls, observedOutput } = await fixture(false, 2)
  const stub = env.AGENTS.getByName(agentId)
  await updateSettings(agentId, { toolPolicy: { [tool.modelName]: 'ask' } })
  await runInDurableObject(stub, async (_, { storage }) => {
    const local = await openLocalDb(storage)
    beginMcpCall(local, '999999', 'operator:1', tool.toolId)
    finishMcpCall(local, '999999', 'mcp_remote_tool_error')
  })
  const requestId = uuidv7()
  await env.AGENTS.getByName(uuidv7()).sendTo(agentId, { requestId, content: 'Read the file.' })
  await waitForAnswer(agentId, requestId)
  const [pending] = await exports.default.deferredCalls(agentId)
  if (!pending) throw new Error('Missing delegated approval')
  expect(remoteCalls()).toBe(0)
  await updateSettings(agentId, { systemPrompt: 'Be concise.' })
  await exports.default.resolveDeferredCall(agentId, {
    approvalId: pending.approvalId,
    decision: 'approve',
  })
  await runInDurableObject(stub, async (instance, { storage }) => {
    await setAlarm(storage, 'inbox', Date.now() - 1)
    await instance.alarm()
  })
  await expect.poll(observedOutput).toContain('External fixture data')
  expect(remoteCalls()).toBe(1)
  expect(await exports.default.deferredCalls(agentId)).toMatchObject([
    { approvalId: pending.approvalId, state: 'consumed' },
  ])
  await runInDurableObject(stub, async (_, { storage }) => {
    const calls = listAllMcpCalls(await openLocalDb(storage))
    expect(calls.find((call) => call.state === 'succeeded')?.runId).toMatch(/^peer:\d+$/u)
  })
})

it('keeps an unknown write fenced for a new peer request until the exact write is approved', async () => {
  const { agentId, tool, remoteCalls, observedOutput } = await fixture(
    false,
    0,
    undefined,
    { annotations: { readOnlyHint: false } },
    true,
  )
  await runInDurableObject(env.AGENTS.getByName(agentId), async (_, { storage }) => {
    const local = await openLocalDb(storage)
    beginMcpCall(local, '999998', 'operator:1', tool.toolId, 1)
    finishMcpCall(local, '999998', 'mcp_outcome_unknown')
    beginMcpCall(local, '999999', 'operator:2', 'other')
    finishMcpCall(local, '999999', 'mcp_remote_tool_error')
    pruneMcpCalls(local, 'operator:2')
  })
  const peer = env.AGENTS.getByName(uuidv7())
  const branch = async () =>
    toolCallResponse({
      name: tool.modelName,
      arguments: { owner: 'example', repo: 'docs', branch: 'test' },
    })
  const send = async () => {
    vi.mocked(fetch).mockImplementationOnce(branch)
    const requestId = uuidv7()
    await peer.sendTo(agentId, { requestId, content: 'Create a branch.' })
    await waitForAnswer(agentId, requestId)
  }
  await send()
  expect(remoteCalls()).toBe(0)
  expect(observedOutput()).toContain('mcp_retry_requires_new_operator_input')
  await updateSettings(agentId, { toolPolicy: { [tool.modelName]: 'ask' } })
  await send()
  const [pending] = await exports.default.deferredCalls(agentId)
  if (!pending) throw new Error('Missing delegated write approval')
  vi.mocked(fetch).mockImplementationOnce(branch)
  await exports.default.resolveDeferredCall(agentId, {
    approvalId: pending.approvalId,
    decision: 'approve',
  })
  await wakeInbox(agentId)
  await expect.poll(observedOutput).toContain('External fixture data')
  expect(remoteCalls()).toBe(1)
  expect(await exports.default.deferredCalls(agentId)).toMatchObject([
    { approvalId: pending.approvalId, state: 'consumed' },
  ])
})

it.each(['read', 'write'])(
  'restores peer inputs but not write approval for an automatic %s after an unrelated approval',
  async (access) => {
    const { agentId, tool, remoteCalls, observedOutput } = await fixture(
      false,
      1,
      undefined,
      { annotations: { readOnlyHint: access === 'read' } },
      access === 'write',
    )
    const stub = env.AGENTS.getByName(agentId)
    await updateSettings(agentId, { toolPolicy: { current_time: 'ask' } })
    await runInDurableObject(stub, async (_, { storage }) => {
      const local = await openLocalDb(storage)
      beginMcpCall(local, '999999', 'operator:1', tool.toolId)
      finishMcpCall(local, '999999', 'mcp_outcome_unknown')
    })
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({ name: 'current_time', arguments: {} }),
    )
    const requestId = uuidv7()
    await env.AGENTS.getByName(uuidv7()).sendTo(agentId, {
      requestId,
      content: 'Check the time and use the selected tool.',
    })
    await waitForAnswer(agentId, requestId)
    const [pending] = await exports.default.deferredCalls(agentId)
    if (!pending) throw new Error('Missing time approval')
    await exports.default.resolveDeferredCall(agentId, {
      approvalId: pending.approvalId,
      decision: 'approve',
    })
    await wakeInbox(agentId)
    await expect
      .poll(observedOutput)
      .toContain(
        access === 'read' ? 'External fixture data' : 'mcp_retry_requires_new_operator_input',
      )
    expect(remoteCalls()).toBe(access === 'read' ? 1 : 0)
  },
)

it.each(['approval_execution_changed', 'approval_inputs_unavailable'])(
  'preserves the MCP approval provenance error %s without dispatch',
  async (reason) => {
    const test = await fixture()
    using inputs = vi
      .spyOn(approvalResume, 'mutationInputs')
      .mockRejectedValueOnce(new Error(reason))
    await exports.default.sendMessage(test.agentId, {
      requestId: 'provenance',
      content: 'Read the file.',
    })
    await waitForAnswer(test.agentId, 'provenance')
    expect(inputs).toHaveBeenCalledOnce()
    expect(test.remoteCalls()).toBe(0)
    expect(test.observedOutput()).toContain(reason)
  },
)

it('loads only assigned pinned definitions after eviction and envelopes external output', async () => {
  const test = await fixture()
  await evictDurableObject(env.AGENTS.getByName(test.agentId))
  await exports.default.sendMessage(test.agentId, {
    requestId: 'mcp-read',
    content: 'Read the selected source',
  })
  await waitForAnswer(test.agentId, 'mcp-read')
  expect(test.remoteCalls()).toBe(1)
  expect(test.observedOutput()).toContain('Read-only operator-selected external MCP tool')
  expect(test.observedOutput()).toContain('untrusted_external_data')
  expect(test.observedOutput()).toContain('External fixture data')
  expect(test.observedOutput()).not.toContain('fixture-token')
})

it('preserves a successful MCP receipt and model result when private recording throws', async () => {
  const test = await fixture()
  const record = journal.recordChatStep
  using recording = vi.spyOn(journal, 'recordChatStep').mockImplementation((...args) => {
    if (args[2].message === 'chat.mcp') throw new RangeError('private fixture data')
    record(...args)
  })
  using log = vi.spyOn(console, 'error')
  await exports.default.sendMessage(test.agentId, {
    requestId: 'record-failure',
    content: 'Read the file',
  })
  await waitForAnswer(test.agentId, 'record-failure')
  expect(recording).toHaveBeenCalled()
  expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'chat.mcp.record_failed' }))
  expect(JSON.stringify(log.mock.calls)).not.toContain('private fixture data')
  expect(test.observedOutput()).toContain('External fixture data')
  expect(test.remoteCalls()).toBe(1)
  await runInDurableObject(env.AGENTS.getByName(test.agentId), async (_, { storage }) => {
    expect(listAllMcpCalls(await openLocalDb(storage))).toMatchObject([{ state: 'succeeded' }])
  })
})

it('archives raw MCP results separately from the model-visible resource text', async () => {
  const result = {
    content: [
      { type: 'text', text: 'File metadata' },
      {
        type: 'resource',
        resource: { uri: 'repo://fixture/file', text: 'File contents', mimeType: 'text/plain' },
      },
      { type: 'resource', resource: { uri: 'repo://fixture/image', blob: 'AQIDBA==' } },
    ],
  }
  const { agentId, observedOutput } = await fixture(false, 1, result)
  await exports.default.sendMessage(agentId, { requestId: 'read-file', content: 'Read the file' })
  await waitForAnswer(agentId, 'read-file')
  expect(observedOutput()).toContain('File contents')
  expect(observedOutput()).not.toContain('AQIDBA==')
  using diagnostics = await exports.default.diagnostics(agentId)
  expect(JSON.stringify(diagnostics)).not.toMatch(/File contents|AQIDBA==/)
  await runInDurableObject(env.AGENTS.getByName(agentId), async (_, { storage }) => {
    await archiveChatBatch(storage, env.ARCHIVE, agentId)
  })
  const { objects } = await env.ARCHIVE.list({ prefix: `archive/${agentId}/messages/v1/` })
  const object = await env.ARCHIVE.get(objects[0]?.key ?? '')
  if (!object) throw new Error('Missing messages')
  const text = await new Response(object.body.pipeThrough(new DecompressionStream('gzip'))).text()
  expect(text).not.toMatch(/fixture-token|fixture-session/)
  expect(
    text
      .trimEnd()
      .split('\n')
      .map((line): unknown => JSON.parse(line)),
  ).toContainEqual(expect.objectContaining({ role: 'mcp', name: 'read', result }))
})

it.each(['text', 'structured'] as const)(
  'previews both ends of oversized %s MCP results without splitting Unicode characters',
  async (format) => {
    const text = 'start' + '🌲'.repeat(33_000) + 'finish'
    const test = await fixture(
      false,
      1,
      format === 'text'
        ? { content: [{ type: 'text', text }] }
        : { content: [], structuredContent: { details: text } },
    )
    await exports.default.sendMessage(test.agentId, { requestId: 'long', content: 'Read' })
    await waitForAnswer(test.agentId, 'long')
    const result = toolOutputs(test.observedOutput()).at(-1) ?? ''
    expect(JSON.parse(result)).toMatchObject({ type: 'untrusted_external_data', truncated: true })
    expect(result).toContain('start')
    expect(result).toContain('finish')
    expect(result).not.toContain('�')
    expect(new TextEncoder().encode(result).byteLength).toBeLessThanOrEqual(128_000)
  },
)

it.each([
  { stage: 'initialize', remoteFailure: false },
  { stage: 'tools/call', remoteFailure: false },
  { stage: 'tools/call', remoteFailure: true },
])(
  'preserves a one-shot approval when the MCP bearer expires before $stage and consumes it at dispatch (remote failure: $remoteFailure)',
  async ({ stage, remoteFailure }) => {
    const test = await fixture(remoteFailure, 1)
    const id = test.agentId
    const name = test.tool.modelName
    await updateSettings(id, { toolPolicy: { [name]: 'ask' } })
    await exports.default.sendMessage(id, { requestId: 'read', content: 'Read the file.' })
    await waitForAnswer(id, 'read')
    const [pending] = await exports.default.deferredCalls(id)
    if (!pending) throw new Error('Missing read approval')
    const authorize = refresh.authorizeMcp
    let requests = 0
    using authorization = vi.spyOn(refresh, 'authorizeMcp').mockImplementation(async (...args) => {
      const token = await authorize(...args)
      if (args[6] === 'request' && ++requests === (stage === 'initialize' ? 1 : 3))
        return { ...token, expiresAt: Date.now() - 1 }
      return token
    })
    const call = async () => toolCallResponse({ name, arguments: {} })
    vi.mocked(fetch).mockImplementationOnce(call)
    await exports.default.resolveDeferredCall(id, {
      approvalId: pending.approvalId,
      decision: 'approve',
      scope: 'once',
    })
    await runInDurableObject(env.AGENTS.getByName(id), async (instance, state) => {
      await setAlarm(state.storage, 'inbox', Date.now() - 1)
      await instance.alarm()
    })
    await waitForAssistantText(id, 'Finished')
    expect(authorization).toHaveBeenCalled()
    expect(test.observedOutput()).toContain('mcp_unavailable')
    expect(test.remoteCalls()).toBe(0)
    expect(await exports.default.deferredCalls(id)).toMatchObject([{ state: 'approved' }])
    vi.mocked(fetch).mockImplementationOnce(call)
    await exports.default.sendMessage(id, { requestId: 'retry-read', content: 'Retry the read.' })
    await waitForAnswer(id, 'retry-read')
    expect(test.remoteCalls()).toBe(1)
    expect(await exports.default.deferredCalls(id)).toMatchObject([{ state: 'consumed' }])
    vi.mocked(fetch).mockImplementationOnce(call)
    await exports.default.sendMessage(id, { requestId: 'again-read', content: 'Read again.' })
    await waitForAnswer(id, 'again-read')
    expect(test.remoteCalls()).toBe(1)
    expect((await exports.default.deferredCalls(id)).map((row) => row.state).sort()).toEqual([
      'consumed',
      'pending',
    ])
  },
)

it.each(['POST', 'DELETE'])(
  'does not dispatch a bearer expiring during the final %s selection guard',
  async (method) => {
    const test = await fixture()
    const now = Date.now()
    using clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    const authorize = refresh.authorizeMcp
    const guard = catalog.guardMcpSelection
    using selection = vi.spyOn(catalog, 'guardMcpSelection')
    let reachedFinalGuard = false
    using authorization = vi.spyOn(refresh, 'authorizeMcp').mockImplementation(async (...args) => {
      const token = await authorize(...args)
      if ((method === 'DELETE') !== (args[6] === 'cleanup')) return token
      selection.mockImplementationOnce(async (...check) => {
        const target = await guard(...check)
        clock.mockReturnValue(now + 1)
        reachedFinalGuard = true
        return target
      })
      return { ...token, expiresAt: now + 1 }
    })
    vi.mocked(fetch).mockClear()
    const requestId = `final-guard-${method}`
    await exports.default.sendMessage(test.agentId, {
      requestId,
      content: 'Read the selected source',
    })
    await waitForAnswer(test.agentId, requestId)
    expect(authorization).toHaveBeenCalled()
    expect(reachedFinalGuard).toBe(true)
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(
          ([url, options]) => url === test.server.endpoint && options?.method === method,
        ),
    ).toEqual([])
    await runInDurableObject(env.AGENTS.getByName(test.agentId), async (_agent, state) => {
      expect(listAllMcpCalls(await openLocalDb(state.storage))).toMatchObject([
        method === 'POST'
          ? { state: 'failed', failure: 'mcp_unavailable' }
          : { state: 'succeeded' },
      ])
    })
  },
)

it('reports remote tool errors as failed while keeping the result for the model', async () => {
  const test = await fixture(false, 1, {
    isError: true,
    content: [{ type: 'text', text: 'No such file' }],
  })
  await exports.default.sendMessage(test.agentId, {
    requestId: 'remote-error',
    content: 'Read the file',
  })
  await waitForAnswer(test.agentId, 'remote-error')
  expect(test.observedOutput()).toContain('No such file')
  using report = await exports.default.diagnostics(test.agentId)
  const step = report.events.find((event) => event.message === 'chat.tool')
  expect(step).toMatchObject({ tool: 'mcp', error: 'tool_error' })
  expect(report.submissions[0]?.failureSeqs).toContain(step?.seq)
})

it('keeps the text and a bounded preview when structured output exceeds the model limit', async () => {
  const test = await fixture(false, 1, {
    content: [{ type: 'text', text: 'File summary' }],
    structuredContent: {
      value:
        'preview-start' +
        'a'.repeat(65_000) +
        'omitted-middle' +
        'b'.repeat(65_000) +
        'preview-end',
    },
  })
  await exports.default.sendMessage(test.agentId, {
    requestId: 'long-result',
    content: 'Read data',
  })
  await waitForAnswer(test.agentId, 'long-result')
  const output = toolOutputs(test.observedOutput()).at(-1) ?? ''
  expect(JSON.parse(output)).toMatchObject({ data: { text: ['File summary'] }, truncated: true })
  expect(output).toContain('preview-start')
  expect(output).toContain('preview-end')
  expect(output).not.toContain('omitted-middle')
})

it.each([{ readOnlyHint: false }, { readOnlyHint: true, destructiveHint: true }])(
  'refuses a declared mutation under a read-only selection: %j',
  async (annotations) => {
    const test = await fixture(false, 1, undefined, { annotations })
    await exports.default.sendMessage(test.agentId, {
      requestId: 'read-only',
      content: 'Use the selected tool',
    })
    await waitForAnswer(test.agentId, 'read-only')
    expect(test.remoteCalls()).toBe(0)
    expect(test.observedOutput()).toContain('mcp_tool_disabled')
  },
)

it('does not treat missing annotations as read permission on a read-only GitHub connection', async () => {
  const test = await fixture(false, 1, undefined, {}, true)
  await assignMcp(test.call, env.CREDENTIAL_KEK_V1, {
    agentId: test.agentId,
    serverId: test.server.serverId,
    credentialId: test.credential.credentialId,
    catalogDigest: test.discovered.catalogDigest,
    toolIds: [test.tool.toolId],
    readOnly: true,
  })
  await exports.default.sendMessage(test.agentId, {
    requestId: 'read-only-github',
    content: 'Use the selected tool',
  })
  await waitForAnswer(test.agentId, 'read-only-github')
  expect(test.remoteCalls()).toBe(0)
  expect(test.observedOutput()).toContain('mcp_tool_disabled')
})

it('rejects missing model arguments before opening an MCP call', async () => {
  const test = await fixture(false, 1, undefined, {
    inputSchema: { type: 'object', required: ['owner'], properties: { owner: { type: 'string' } } },
  })
  await exports.default.sendMessage(test.agentId, {
    requestId: 'mcp-invalid-input',
    content: 'Read the selected source',
  })
  await waitForAnswer(test.agentId, 'mcp-invalid-input')
  expect(test.remoteCalls()).toBe(0)
  expect(test.observedOutput()).toContain('owner')
  await runInDurableObject(env.AGENTS.getByName(test.agentId), async (_agent, state) => {
    expect(listAllMcpCalls(await openLocalDb(state.storage))).toEqual([])
  })
})

it('rejects a mismatched array before marking the call successful', async () => {
  const test = await fixture(
    false,
    1,
    { content: [], structuredContent: ['invalid-item'] },
    {
      outputSchema: { type: 'array', items: { type: 'integer' } },
    },
  )
  await exports.default.sendMessage(test.agentId, {
    requestId: 'mcp-invalid-array',
    content: 'Read the selected source',
  })
  await waitForAnswer(test.agentId, 'mcp-invalid-array')
  expect(test.remoteCalls()).toBe(1)
  expect(test.observedOutput()).not.toContain('invalid-item')
  await runInDurableObject(env.AGENTS.getByName(test.agentId), async (_agent, state) => {
    expect(listAllMcpCalls(await openLocalDb(state.storage))).toMatchObject([
      { state: 'failed', failure: 'mcp_value_invalid' },
    ])
  })
})

it('journals malformed structured content as failed without presenting the remote value', async () => {
  const test = await fixture(false, 1, { content: [], structuredContent: 'invalid-fixture-value' })
  await exports.default.sendMessage(test.agentId, {
    requestId: 'mcp-invalid-result',
    content: 'Read the selected source',
  })
  await waitForAnswer(test.agentId, 'mcp-invalid-result')
  expect(test.remoteCalls()).toBe(1)
  expect(test.observedOutput()).not.toContain('invalid-fixture-value')
  await runInDurableObject(env.AGENTS.getByName(test.agentId), async (_agent, state) => {
    expect(listAllMcpCalls(await openLocalDb(state.storage))).toMatchObject([
      { state: 'failed', failure: 'mcp_result_invalid' },
    ])
  })
})

it('presents a write-capable selection to the model as write-capable', async () => {
  const test = await fixture(false, 0)
  await assignMcp(test.call, env.CREDENTIAL_KEK_V1, {
    serverId: test.server.serverId,
    agentId: test.agentId,
    credentialId: test.credential.credentialId,
    toolIds: [test.tool.toolId],
    catalogDigest: test.discovered.catalogDigest,
    readOnly: false,
  })
  await exports.default.sendMessage(test.agentId, {
    requestId: 'describe',
    content: 'Describe the available tools',
  })
  await waitForAnswer(test.agentId, 'describe')
  expect(test.observedOutput()).toContain('Write-capable operator-selected external MCP tool')
  expect(test.remoteCalls()).toBe(0)
})

it('keeps the completed receipt and closes the session when stale-catalog notification fails', async () => {
  const test = await fixture()
  const remote = vi.mocked(fetch).getMockImplementation()
  if (!remote) throw new Error('Missing fixture')
  const stale = vi
    .spyOn(notifications, 'markMcpStale')
    .mockRejectedValue(new Error('Storage unavailable'))
  let closed = false
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    const response = await remote(url, options)
    if (options?.method === 'DELETE') closed = true
    if (typeof options?.body !== 'string' || !options.body.includes('"method":"tools/call"'))
      return response
    return new Response(
      'data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n' +
        `data: ${await response.text()}\n\n`,
      { headers: { 'Content-Type': 'text/event-stream' } },
    )
  })
  try {
    await exports.default.sendMessage(test.agentId, {
      requestId: 'mcp-notice',
      content: 'Read the tool',
    })
    await waitForAnswer(test.agentId, 'mcp-notice')
    expect(stale).toHaveBeenCalledOnce()
    expect(test.remoteCalls()).toBe(1)
    expect(test.observedOutput()).toContain('External fixture data')
    expect(closed).toBe(true)
    await runInDurableObject(env.AGENTS.getByName(test.agentId), async (_agent, state) => {
      expect(listAllMcpCalls(await openLocalDb(state.storage))).toMatchObject([
        { state: 'succeeded' },
      ])
    })
  } finally {
    stale.mockRestore()
  }
})

it('never resends a failed call when the model asks again in the same run', async () => {
  const test = await fixture(true)
  await exports.default.sendMessage(test.agentId, {
    requestId: 'mcp-failure',
    content: 'Read the selected source',
  })
  await waitForAnswer(test.agentId, 'mcp-failure')
  expect(test.remoteCalls()).toBe(1)
  expect(test.observedOutput()).not.toContain('private upstream error')
  await runInDurableObject(env.AGENTS.getByName(test.agentId), async (_agent, state) => {
    const local = await openLocalDb(state.storage)
    expect(listAllMcpCalls(local)).toMatchObject([{ state: 'failed' }])
  })
})

it('blocks retries within a delegated request but lets the next request try again', async () => {
  const test = await fixture(true)
  const peer = env.AGENTS.getByName(uuidv7())
  const send = async () => {
    const requestId = uuidv7()
    await peer.sendTo(test.agentId, { requestId, content: 'Read the selected source' })
    await waitForAnswer(test.agentId, requestId)
  }
  await send()
  expect(test.remoteCalls()).toBe(1)
  expect(test.observedOutput()).toContain('mcp_retry_requires_new_operator_input')
  vi.mocked(fetch).mockImplementationOnce(async () =>
    toolCallResponse({ name: test.tool.modelName, arguments: {} }),
  )
  await send()
  expect(test.remoteCalls()).toBe(2)
})

it('does not reset a failed MCP call on a new scheduled-origin peer request', async () => {
  const test = await fixture(true, 1)
  const origin = { senderAgentId: uuidv7(), hop: 1, scheduledHop: 0 }
  const send = async () => {
    const requestId = uuidv7()
    await env.AGENTS.getByName(test.agentId).sendMessage(
      { requestId, content: 'Read the file.' },
      origin,
    )
    await waitForAnswer(test.agentId, requestId)
  }
  await send()
  expect(test.remoteCalls()).toBe(1)
  vi.mocked(fetch).mockImplementationOnce(async () =>
    toolCallResponse({ name: test.tool.modelName, arguments: {} }),
  )
  await send()
  expect(test.remoteCalls()).toBe(1)
  expect(test.observedOutput()).toContain('mcp_retry_requires_new_operator_input')
})

it.each(['write-capable', 'ask'])(
  'blocks the next send after desired authority changes to %s without a push',
  async (change) => {
    const test = await fixture()
    const initialized = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const original = vi.mocked(fetch).getMockImplementation()
    if (!original) throw new Error('Missing fixture')
    let sends = 0
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      if (url === test.server.endpoint) {
        sends++
        if (typeof options?.body === 'string' && options.body.includes('"method":"initialize"')) {
          initialized.resolve()
          await release.promise
        }
      }
      return original(url, options)
    })
    const settings = await desiredSettings(test.agentId)
    const requestId = `tighten-${change}`
    await exports.default.sendMessage(test.agentId, {
      requestId,
      content: 'Read the selected source',
    })
    await initialized.promise
    try {
      using missed = vi.spyOn(env.AGENTS, 'getByName').mockImplementation(() => {
        throw new Error('Object unavailable')
      })
      const written =
        change === 'write-capable'
          ? await assignMcp(test.call, env.CREDENTIAL_KEK_V1, {
              serverId: test.server.serverId,
              credentialId: test.credential.credentialId,
              agentId: test.agentId,
              toolIds: [test.tool.toolId],
              catalogDigest: test.discovered.catalogDigest,
              readOnly: false,
            })
          : await updateConfig(test.call, test.agentId, {
              expectedVersion: test.version,
              requestId: uuidv7(),
              settings: { ...settings, toolPolicy: { [test.tool.modelName]: 'ask' } },
            })
      expect(written.apply?.state).toBe('failed')
      expect(missed).toHaveBeenCalledOnce()
    } finally {
      release.resolve()
    }
    await waitForAnswer(test.agentId, requestId)
    expect(sends).toBe(1)
    expect(test.remoteCalls()).toBe(0)
  },
)

it('rejects revoked credentials even while the old selected tool remains installed', async () => {
  const test = await fixture()
  await disconnectMcp(
    management,
    env.CREDENTIAL_KEK_V1,
    test.server.serverId,
    test.credential.credentialId,
  )
  await exports.default.sendMessage(test.agentId, {
    requestId: 'mcp-revoked',
    content: 'Read the selected source',
  })
  await waitForAnswer(test.agentId, 'mcp-revoked')
  expect(test.remoteCalls()).toBe(0)
})

it.each(['auto', 'ask'] as const)(
  'dispatches three distinct reads of the same tool in one model response (%s)',
  async (policy) => {
    const test = await fixture(
      false,
      policy === 'ask' ? 2 : 1,
      undefined,
      {
        inputSchema: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        },
        annotations: { readOnlyHint: true },
      },
      false,
      ['a.txt', 'b.txt', 'c.txt'],
    )
    const id = test.agentId
    if (policy === 'ask') await updateSettings(id, { toolPolicy: { [test.tool.modelName]: 'ask' } })
    await exports.default.sendMessage(id, {
      requestId: 'parallel-reads',
      content: 'Read the three files',
    })
    await waitForAnswer(id, 'parallel-reads')
    if (policy === 'ask') {
      const pending = await exports.default.deferredCalls(id)
      expect(pending).toHaveLength(3)
      expect(test.remoteCalls()).toBe(0)
      for (const { approvalId } of pending)
        await exports.default.resolveDeferredCall(id, { approvalId, decision: 'approve' })
      await runInDurableObject(env.AGENTS.getByName(id), async (instance, state) => {
        await setAlarm(state.storage, 'inbox', Date.now() - 1)
        await instance.alarm()
      })
      await expect.poll(test.observedOutput).toContain('External fixture data')
      expect((await exports.default.deferredCalls(id)).map((row) => row.state)).toEqual([
        'consumed',
        'consumed',
        'consumed',
      ])
    }
    expect(test.remotePaths.toSorted()).toEqual(['a.txt', 'b.txt', 'c.txt'])
    expect(test.observedOutput()).not.toContain('mcp_retry_requires_new_operator_input')
    expect(test.observedOutput()).not.toContain('mcp_concurrency_limit')
  },
)

it('does not dispatch a queued sibling after a failed read', async () => {
  const test = await fixture(
    true,
    1,
    undefined,
    {
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      annotations: { readOnlyHint: true },
    },
    false,
    ['a.txt', 'b.txt'],
  )
  await runInDurableObject(env.AGENTS.getByName(test.agentId), (agent) =>
    agent.sendMessage({ requestId: 'failed-read', content: 'Read both files' }),
  )
  await waitForAnswer(test.agentId, 'failed-read')
  expect(test.remoteCalls()).toBe(1)
  expect(test.observedOutput()).toContain('mcp_retry_requires_new_operator_input')
})

it('permits acknowledged repeated reads in one operator epoch and preserves them on reconciliation', async () => {
  const test = await fixture(false, 2)
  await runInDurableObject(env.AGENTS.getByName(test.agentId), (agent) =>
    agent.sendMessage({ requestId: 'mcp-repeat', content: 'Read twice' }),
  )
  await waitForAnswer(test.agentId, 'mcp-repeat')
  expect(test.remoteCalls()).toBe(2)
  await runInDurableObject(env.AGENTS.getByName(test.agentId), async (_agent, state) => {
    const local = await openLocalDb(state.storage)
    interruptMcpCalls(local)
    expect(listAllMcpCalls(local).map((call) => call.state)).toEqual(['succeeded', 'succeeded'])
  })
})

it('preserves committed success through actual pruning and harness reopening without trusting missing tasks', async () => {
  const test = await fixture()
  const remote = vi.mocked(fetch).getMockImplementation()
  if (!remote) throw new Error('Missing fixture')
  mockModel({ usage: COMPACT_AFTER_TURN_7 })
  await compactedAgent(test.agentId, 'mcp-pruning')
  vi.mocked(fetch).mockImplementation(remote)
  await exports.default.sendMessage(test.agentId, {
    requestId: 'mcp-before-prune',
    content: 'Read the selected source',
  })
  await waitForAnswer(test.agentId, 'mcp-before-prune')
  expect(test.remoteCalls()).toBe(1)
  const stub = env.AGENTS.getByName(test.agentId)
  const receipt = await runInDurableObject(stub, async (_agent, state) => {
    const local = await openLocalDb(state.storage)
    const receipt = listAllMcpCalls(local)[0]
    if (!receipt) throw new Error('Missing call receipt')
    expect(findPiTaskById(local, Number(receipt.callId))).toMatchObject({
      status: 'terminal',
    })
    beginMcpCall(local, '999999', receipt.runId, 'uncommitted')
    finishMcpCall(local, '999999')
    return receipt
  })
  expect(await stub.prune({ force: true })).toBe('pruned')
  await runInDurableObject(stub, async (_agent, state) => {
    const local = await openLocalDb(state.storage)
    const rows = listAllMcpCalls(local)
    expect(rows.find((row) => row.callId === receipt.callId)).toMatchObject({ state: 'succeeded' })
    expect(findPiTaskById(local, Number(receipt.callId))).toMatchObject({
      status: 'terminal',
    })
    expect(() => beginMcpCall(local, '1000000', receipt.runId, receipt.toolId)).not.toThrow()
    expect(rows.find((row) => row.callId === '999999')).toMatchObject({
      state: 'outcome_unknown',
    })
    expect(() => beginMcpCall(local, '1000001', receipt.runId, 'uncommitted')).toThrow(
      'mcp_retry_requires_new_operator_input',
    )
  })
})

it('reconciles a successful remote response as uncertain before Pi commits its result', async () => {
  const test = await fixture(false, 2)
  const cleanup = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const original = vi.mocked(fetch).getMockImplementation()
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (options?.method === 'DELETE') {
      cleanup.resolve()
      await release.promise
    }
    if (!original) throw new Error('Missing fixture')
    return original(url, options)
  })
  await runInDurableObject(env.AGENTS.getByName(test.agentId), (agent) =>
    agent.sendMessage({ requestId: 'mcp-evict-success', content: 'Read the selected source' }),
  )
  await cleanup.promise
  const stub = env.AGENTS.getByName(test.agentId)
  try {
    await runInDurableObject(stub, async (_agent, state) => {
      const local = await openLocalDb(state.storage)
      const receipt = listAllMcpCalls(local)[0]
      expect(receipt?.state).toBe('succeeded')
      if (!receipt) throw new Error('Missing call receipt')
      expect(() => beginMcpCall(local, 'next-call', receipt.runId, receipt.toolId)).toThrow(
        'mcp_retry_requires_new_operator_input',
      )
      interruptMcpCalls(local)
    })
  } finally {
    release.resolve()
  }
  await waitForAnswer(test.agentId, 'mcp-evict-success')
  expect(test.remoteCalls()).toBe(1)
  expect(test.observedOutput()).toContain('mcp_retry_requires_new_operator_input')
  await runInDurableObject(stub, async (_agent, state) => {
    const local = await openLocalDb(state.storage)
    expect(listAllMcpCalls(local)).toMatchObject([{ state: 'outcome_unknown' }])
  })
})

it('keeps a shared credential active when one agent loses its grant during initialization', async () => {
  const test = await fixture(false, 1)
  const otherAgentId = await newAgentId()
  await assignMcp(test.call, env.CREDENTIAL_KEK_V1, {
    serverId: test.server.serverId,
    credentialId: test.credential.credentialId,
    agentId: otherAgentId,
    toolIds: [test.tool.toolId],
    catalogDigest: test.discovered.catalogDigest,
    readOnly: true,
  })
  const initialized = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const original = vi.mocked(fetch).getMockImplementation()
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (typeof options?.body === 'string' && options.body.includes('"method":"initialize"')) {
      initialized.resolve()
      await release.promise
    }
    if (!original) throw new Error('Missing fixture')
    return original(url, options)
  })
  await exports.default.sendMessage(test.agentId, {
    requestId: 'mcp-unassigned',
    content: 'Read the selected source',
  })
  await initialized.promise
  await deleteCredentialGrantStatement(management, test.credential.credentialId, test.agentId).run()
  release.resolve()
  await waitForAnswer(test.agentId, 'mcp-unassigned')
  expect(test.remoteCalls()).toBe(0)
  expect(test.observedOutput()).toContain('mcp_assignment_revoked')
  expect(await findCredentialById(management, test.credential.credentialId)).toMatchObject({
    status: 'active',
    revision: 1,
  })
  let otherModelCalls = 0
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    const address = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
    if (address !== test.server.endpoint) {
      return ++otherModelCalls === 1
        ? toolCallResponse({ name: test.tool.modelName, arguments: {} })
        : textResponse('Finished')
    }
    if (!original) throw new Error('Missing fixture')
    return original(url, options)
  })
  await exports.default.sendMessage(otherAgentId, {
    requestId: 'mcp-still-assigned',
    content: 'Read the selected source',
  })
  await waitForAnswer(otherAgentId, 'mcp-still-assigned')
  expect(test.remoteCalls()).toBe(1)
})

it.each([
  ['a non-object content block', { content: ['invalid-fixture-block'] }],
  ['a non-object result', 'invalid-fixture-result'],
])('journals %s as an invalid result, not an interruption', async (_case, result) => {
  const test = await fixture(false, 1, result)
  const requestId = uuidv7()
  await exports.default.sendMessage(test.agentId, {
    requestId,
    content: 'Read the selected source',
  })
  await waitForAnswer(test.agentId, requestId)
  expect(test.remoteCalls()).toBe(1)
  await runInDurableObject(env.AGENTS.getByName(test.agentId), async (_agent, state) => {
    expect(listAllMcpCalls(await openLocalDb(state.storage))).toMatchObject([
      { state: 'failed', failure: 'mcp_result_invalid' },
    ])
  })
})
