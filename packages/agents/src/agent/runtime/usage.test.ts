import { runInDurableObject, evictDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { createCredentialStore } from '../../credentials/store.service.ts'
import { management, newAgentId } from '../../testing/management.ts'
import { insertMcpRequestStatement } from '../../mcp/registration/requests.repository.ts'
import { textResponse, toolCallResponse } from '../../testing/model.ts'
import { waitForAnswer } from '../../testing/rpc.ts'
import { listAllUsage } from '../../testing/test-db.repository.ts'
import { managementDb } from '../../control-plane/db.ts'
import { createAgentModels } from '../../control-plane/models.ts'
import { openLocalDb } from '../local-db/local.ts'
import { recentChatSteps } from '../local-db/chat.repository.ts'
import { chatRecorder } from './chat-archive.ts'
import { usageModels } from './usage.ts'

afterEach(() => vi.restoreAllMocks())

it('records real working turns once with selected credentials across eviction', async () => {
  const id = await newAgentId()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => textResponse('Usage recorded'))
  for (const requestId of ['first', 'second']) {
    using sent = await exports.default.sendMessage(id, { requestId, content: 'Hello' })
    expect(sent.agentId).toBe(id)
    await waitForAnswer(id, requestId)
    await evictDurableObject(env.AGENTS.getByName(id))
  }
  const rows = await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
    const local = await openLocalDb(state.storage)
    return listAllUsage(local.sql)
  })
  expect(rows).toHaveLength(2)
  for (const row of rows)
    expect(row).toMatchObject({
      chargedAgentId: id,
      actorKind: 'user',
      status: 'succeeded',
      usageState: 'reported',
      credentialKind: 'api_key',
      input: 5,
      output: 4,
      totalTokens: 9,
    })
  expect(rows[0]?.credentialId).toBeTruthy()
  expect(rows[0]?.seq).not.toBe(rows[1]?.seq)
})

it('attributes a host registration notice to system after an owner turn', async () => {
  const id = await newAgentId()
  const peer = env.AGENTS.getByName(id)
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => textResponse('Noted'))
  await exports.default.sendMessage(id, { requestId: 'owner', content: 'Hello' })
  await waitForAnswer(id, 'owner')
  const requestId = crypto.randomUUID()
  await insertMcpRequestStatement(management, {
    requestId,
    sourceAgentId: id,
    conversationId: '1',
    entryId: 1,
    submissionId: '1',
    serverId: null,
    serverRevision: null,
    credentialId: null,
    status: 'failed',
    name: 'test',
    notifiedAt: null,
    expiresAt: Date.now() + 60000,
    createdAt: Date.now(),
  }).run()
  await peer.mcpRegistrationNotice(requestId)
  await expect
    .poll(() =>
      runInDurableObject(peer, async (_, state) =>
        listAllUsage((await openLocalDb(state.storage)).sql).map((row) => [
          row.actorKind,
          row.status,
        ]),
      ),
    )
    .toEqual([
      ['user', 'succeeded'],
      ['system', 'succeeded'],
    ])
})

it('charges peer contact to the receiver rather than the sender', async () => {
  const sender = await newAgentId()
  const receiver = await newAgentId()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => textResponse('Peer reply'))
  await env.AGENTS.getByName(sender).sendTo(receiver, { requestId: 'usage-peer', content: 'Hello' })
  await waitForAnswer(receiver, 'usage-peer')
  const rows = await runInDurableObject(env.AGENTS.getByName(receiver), async (_, state) =>
    listAllUsage((await openLocalDb(state.storage)).sql),
  )
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ chargedAgentId: receiver, actorKind: 'agent' })
})

it('keeps peer attribution when a completed user request is replayed during its tool loop', async () => {
  const sender = await newAgentId()
  const receiver = await newAgentId()
  const held = Promise.withResolvers<Response>()
  const entered = Promise.withResolvers<void>()
  let calls = 0
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    calls += 1
    if (calls === 2) {
      entered.resolve()
      return held.promise
    }
    return textResponse('Done')
  })
  using original = await exports.default.sendMessage(receiver, {
    requestId: 'old-user',
    content: 'Hello',
  })
  await waitForAnswer(receiver, 'old-user')
  await env.AGENTS.getByName(sender).sendTo(receiver, { requestId: 'peer-loop', content: 'Time?' })
  await entered.promise
  try {
    using replay = await exports.default.sendMessage(receiver, {
      requestId: 'old-user',
      content: 'Hello',
    })
    expect(replay.submissionId).toBe(original.submissionId)
  } finally {
    held.resolve(toolCallResponse({ name: 'current_time', arguments: {} }))
  }
  await waitForAnswer(receiver, 'peer-loop')
  const rows = await runInDurableObject(env.AGENTS.getByName(receiver), async (_, state) =>
    listAllUsage((await openLocalDb(state.storage)).sql),
  )
  expect(rows.map((row) => row.actorKind)).toEqual(['user', 'agent', 'agent'])
})

it('counts completeSimple once and separate outer retries separately, preserving all events', async () => {
  const id = await newAgentId()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => textResponse('Summary', 20))
  await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
    const local = await openLocalDb(state.storage)
    const credential = createCredentialStore(
      managementDb(env.MANAGEMENT_DB),
      async () => id,
      () => env.CREDENTIAL_KEK_V1,
    )
    const models = usageModels(
      createAgentModels(),
      local,
      async () => ({ chargedAgentId: id, actorKind: 'system' }),
      credential.scoped,
      () => {
        throw new Error('Unexpected storage failure')
      },
      undefined,
      chatRecorder(local, env),
    )
    const model = models.getModel('openai', 'gpt-4o-mini')
    if (!model) throw new Error('Missing test model')
    const context = {
      messages: [{ role: 'user', content: 'Summarize', timestamp: Date.now() } as const],
    }
    const message = await models.completeSimple(model, context)
    expect(message.stopReason).toBe('stop')
    const stream = models.streamSimple(model, context)
    const events = []
    for await (const event of stream) events.push(event.type)
    expect(events).toContain('text_delta')
    expect(events.at(-1)).toBe('done')
    expect((await stream.result()).usage.input).toBe(20)
    const rows = listAllUsage(local.sql)
    expect(rows).toHaveLength(2)
    expect(rows.map((row) => row.input)).toEqual([20, 20])
    expect(
      recentChatSteps(local).filter((step) => step.message === 'chat.model.started'),
    ).toMatchObject([{ submissionIds: [] }, { submissionIds: [] }])
    expect(rows.every((row) => row.credentialId && row.totalCost !== null)).toBe(true)
  })
})
