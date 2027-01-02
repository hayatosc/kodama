/** Archive retries, lifecycle and event-time provenance across real storage boundaries. @module */
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { expect, it, vi } from 'vite-plus/test'
import manifest from '../../../../package.json' with { type: 'json' }
import { holdStatus, newAgentId, updateSettings } from '../../../testing/management.ts'
import { textResponse, toolCallResponse } from '../../../testing/model.ts'
import { useMockModel, waitForAnswer } from '../../../testing/rpc.ts'
import { claimChatBatch, pendingChatSteps, recentChatSteps } from '../../object-storage/chat.ts'
import { alarmAt, setAlarm } from './alarms.ts'
import { archiveChatBatch, chatRecorder } from './chat-archive.ts'
import { uuidv7 } from '../../../shared/uuid.ts'
import { workObjectName } from '../../../protocol/object-names.ts'

useMockModel()

async function send(id: string, requestId: string) {
  using sent = await exports.default.sendMessage(id, { requestId, content: 'private prompt' })
  await waitForAnswer(id, requestId)
  return sent.submissionId
}

async function readArchive(id: string) {
  const { objects } = await env.ARCHIVE.list({ prefix: `archive/${id}/diagnostics/v1/` })
  const lines: string[] = []
  for (const { key } of objects) {
    const object = await env.ARCHIVE.get(key)
    if (!object) throw new Error('Missing archive')
    const text = await new Response(object.body.pipeThrough(new DecompressionStream('gzip'))).text()
    expect(text).not.toMatch(/private prompt|private-id|Hello from Kodama/)
    expect(text.endsWith('\n')).toBe(true)
    lines.push(...text.trimEnd().split('\n'))
  }
  return {
    keys: objects.map((object) => object.key),
    events: lines.map((line): unknown => JSON.parse(line)),
  }
}

async function messages(id: string) {
  const { objects } = await env.ARCHIVE.list({ prefix: `archive/${id}/messages/v1/` })
  const rows: unknown[] = []
  for (const { key } of objects) {
    const object = await env.ARCHIVE.get(key)
    if (!object) throw new Error('Missing message archive')
    const text = await new Response(object.body.pipeThrough(new DecompressionStream('gzip'))).text()
    for (const line of text.trimEnd().split('\n')) rows.push(JSON.parse(line))
  }
  return rows
}

it('recovers private bodies after a legacy exporter advances the event cursor', async () => {
  const id = await newAgentId()
  await runInDurableObject(env.AGENTS.getByName(id), async (_, { storage }) => {
    chatRecorder(storage, env)(
      [],
      { message: 'chat.mcp', taskId: 1 },
      { role: 'mcp', name: 'read', arguments: {}, result: 'preserved' },
    )
    const batch = claimChatBatch(storage)
    expect(batch?.speech).toEqual([])
    storage.kv.put('kodama:chat-cursor', { last: 1, archived: 1 })
    storage.kv.delete('kodama:chat-step:0000000000000001')
    expect(pendingChatSteps(storage)).toBe(1)
    await archiveChatBatch(storage, env.ARCHIVE, id)
    expect(pendingChatSteps(storage)).toBe(0)
  })
  expect(await messages(id)).toEqual([expect.objectContaining({ seq: 1, result: 'preserved' })])
})

it('retains the claimed payload when another exporter acknowledges it during R2 verification', async () => {
  const id = await newAgentId()
  await runInDurableObject(env.AGENTS.getByName(id), async (_, { storage }) => {
    chatRecorder(storage, env)(
      [],
      { message: 'chat.mcp', taskId: 1 },
      { role: 'mcp', name: 'read', arguments: {}, result: 'saved' },
    )
    const get = env.ARCHIVE.get.bind(env.ARCHIVE)
    using verification = vi.spyOn(env.ARCHIVE, 'get').mockImplementationOnce(async (key) => {
      await archiveChatBatch(storage, env.ARCHIVE, id)
      expect(pendingChatSteps(storage)).toBe(0)
      return get(key)
    })
    await archiveChatBatch(storage, env.ARCHIVE, id)
    expect(verification).toHaveBeenCalledTimes(4)
  })
  expect(await messages(id)).toEqual([expect.objectContaining({ role: 'mcp', result: 'saved' })])
})

it('keeps speech off diagnostic surfaces and retries a failed message write without duplicating a replay', async () => {
  const id = await newAgentId()
  using log = vi.spyOn(console, 'info').mockImplementation(() => {})
  const submission = await send(id, 'private-id')
  await send(id, 'private-id')
  await expect
    .poll(async () => {
      using report = await exports.default.diagnostics(id)
      expect(JSON.stringify(report)).not.toMatch(/private prompt|Hello from Kodama/)
      return report.events.some((event) => event.message === 'chat.settled')
    })
    .toBe(true)
  const stub = env.AGENTS.getByName(id)
  await runInDurableObject(stub, async (_, { storage }) => {
    const get = env.ARCHIVE.get.bind(env.ARCHIVE)
    using missing = vi
      .spyOn(env.ARCHIVE, 'get')
      .mockImplementation(async (key) => (key.includes('/messages/') ? null : get(key)))
    await expect(archiveChatBatch(storage, env.ARCHIVE, id)).rejects.toThrow(
      'Chat archive verification failed',
    )
    expect(missing).toHaveBeenCalledTimes(2)
    expect(pendingChatSteps(storage)).toBeGreaterThan(0)
  })
  await evictDurableObject(stub)
  await runInDurableObject(stub, async (_, { storage }) => {
    await archiveChatBatch(storage, env.ARCHIVE, id)
    expect(Array.from(storage.kv.list({ prefix: 'kodama:chat-text:' }))).toEqual([])
    expect(Array.from(storage.kv.list({ prefix: 'kodama:chat-part:' }))).toEqual([])
  })
  const { events } = await readArchive(id)
  expect(events).toContainEqual(expect.objectContaining({ seq: 1, message: 'chat.admitted' }))
  expect(await messages(id)).toEqual([
    expect.objectContaining({
      agentId: id,
      submissionIds: [submission],
      seq: 1,
      role: 'user',
      text: 'private prompt',
      truncated: false,
    }),
    expect.objectContaining({
      role: 'context',
      submissionIds: [submission],
      context: expect.objectContaining({ messages: expect.any(Array) }),
    }),
    expect.objectContaining({
      agentId: id,
      submissionIds: [submission],
      role: 'assistant',
      text: 'Hello from Kodama',
      truncated: false,
    }),
  ])
  expect(JSON.stringify(log.mock.calls)).not.toMatch(/private prompt|Hello from Kodama/)
})

it('archives model inputs, tool calls and committed results without putting their bodies in diagnostics', async () => {
  const id = await newAgentId()
  await updateSettings(id, {
    systemPrompt: 'private instructions',
    tools: ['create_artifact'],
    toolPolicy: { create_artifact: 'allow' },
  })
  const call = {
    name: 'create_artifact',
    arguments: { filename: 'private.txt', content: 'private file' },
  }
  vi.mocked(fetch)
    .mockImplementationOnce(async () => toolCallResponse(call))
    .mockImplementationOnce(async () => textResponse('Saved'))
  await send(id, 'private-tool')
  await runInDurableObject(env.AGENTS.getByName(id), async (_, { storage }) => {
    await archiveChatBatch(storage, env.ARCHIVE, id)
  })
  const rows = await messages(id)
  expect(rows).toContainEqual(
    expect.objectContaining({ role: 'assistant', toolCalls: [expect.objectContaining(call)] }),
  )
  expect(rows).toContainEqual(
    expect.objectContaining({
      role: 'tool',
      result: expect.objectContaining({ toolName: call.name, isError: false }),
    }),
  )
  const inputs = rows.filter(
    (row) => typeof row === 'object' && row !== null && 'role' in row && row.role === 'context',
  )
  expect(inputs).toHaveLength(2)
  expect(JSON.stringify(inputs[0])).toContain('private instructions')
  expect(JSON.stringify(inputs[0])).toContain(call.name)
  expect(JSON.stringify(inputs[1])).toContain('artifactId')
  expect(JSON.stringify(await readArchive(id))).not.toMatch(
    /private instructions|private.txt|private file|artifactId/,
  )
})

it('archives the original peer speech for a fresh background input', async () => {
  const id = await newAgentId()
  await exports.default.ingestEvent(id, {
    requestId: 'peer-new',
    source: 'peer',
    sessionMode: 'new',
    content: 'Peer speech',
  })
  const stub = env.AGENTS.getByName(id)
  await runInDurableObject(stub, async (instance, { storage }) => {
    await setAlarm(storage, 'inbox', Date.now() - 1)
    await instance.alarm()
  })
  await waitForAnswer(id, 'peer-new')
  await runInDurableObject(stub, async (_, { storage }) => {
    await archiveChatBatch(storage, env.ARCHIVE, id)
  })
  expect(await messages(id)).toContainEqual(
    expect.objectContaining({ role: 'peer', text: '[Event source=peer]\nPeer speech' }),
  )
})

it('splits text-heavy batches without losing peer messages or breaking a Unicode pair', async () => {
  const id = await newAgentId()
  await send(id, 'private-id')
  const stub = env.AGENTS.getByName(id)
  await runInDurableObject(stub, async (_, { storage }) => {
    const first = recentChatSteps(storage)[0]
    if (!first) throw new Error('Missing submission')
    const record = chatRecorder(storage, env)
    for (let i = 0; i < 16; i++) {
      record(
        first.submissionIds,
        { message: 'chat.admitted', actorKind: 'agent', replay: false, durationMs: 0 },
        { role: 'peer', text: i === 15 ? 'a'.repeat(1_048_575) + '🐦' : `peer-${i}` },
      )
    }
    await archiveChatBatch(storage, env.ARCHIVE, id)
    expect(pendingChatSteps(storage)).toBeGreaterThan(0)
    await archiveChatBatch(storage, env.ARCHIVE, id)
    expect(pendingChatSteps(storage)).toBe(0)
  })
  const rows = await messages(id)
  expect(rows).toHaveLength(19)
  expect(rows.at(-1)).toMatchObject({
    role: 'peer',
    truncated: false,
    text: 'a'.repeat(1_048_575) + '🐦',
  })
})

it('archives via the alarm after eviction, using each event’s original version and submission', async () => {
  const id = await newAgentId()
  const stub = env.AGENTS.getByName(id)
  const first = await send(id, 'private-id-1')
  await updateSettings(id, { tools: [] })
  const second = await send(id, 'private-id-2')
  await expect
    .poll(async () => {
      using snapshot = await exports.default.diagnostics(id)
      return snapshot.events.filter((event) => event.message === 'chat.settled').length
    })
    .toBe(2)
  using report = await exports.default.diagnostics(id)
  await evictDurableObject(stub)
  await runInDurableObject(stub, async (agent, { storage }) => {
    expect(alarmAt(storage, 'chat-archive')).toBeDefined()
    await setAlarm(storage, 'chat-archive', Date.now())
    await agent.alarm()
    expect(pendingChatSteps(storage)).toBe(0)
  })
  const { events, keys } = await readArchive(id)
  expect(keys).toHaveLength(1)
  expect(events).toEqual(report.events.map((step) => ({ agentId: id, ...step })))
  for (const [submission, version] of [
    [first, 1],
    [second, 2],
  ] as const) {
    expect(events).toContainEqual(
      expect.objectContaining({
        message: 'chat.settled',
        status: 'done',
        submissionIds: [submission],
        inputEntryId: expect.any(Number),
        answerEntryId: expect.any(Number),
      }),
    )
    expect(events).toContainEqual(
      expect.objectContaining({
        message: 'chat.model.finished',
        submissionIds: [submission],
        version: {
          workerVersion: env.WORKER_VERSION.id,
          commit: '1234567890abcdef1234567890abcdef12345678',
          piDurable: manifest.dependencies['@earendil-works/pi-durable'],
          configVersion: version,
        },
      }),
    )
  }
})

it('pins an unverified R2 range across eviction and concurrent appends, then drains without gaps or duplicates', async () => {
  const id = await newAgentId()
  const stub = env.AGENTS.getByName(id)
  await send(id, 'private-id')
  await expect
    .poll(async () => {
      using snapshot = await exports.default.diagnostics(id)
      return snapshot.events.at(-1)?.message
    })
    .toBe('chat.settled')
  await runInDurableObject(stub, async (_agent, { storage }) => {
    const before = recentChatSteps(storage)
    const first = before[0]
    if (!first) throw new Error('Missing submission')
    using missing = vi.spyOn(env.ARCHIVE, 'get').mockResolvedValueOnce(null)
    await expect(archiveChatBatch(storage, env.ARCHIVE, id)).rejects.toThrow(
      'Chat archive verification failed',
    )
    expect(missing).toHaveBeenCalledOnce()
    const record = chatRecorder(storage, env)
    for (let i = 0; i < 513; i++)
      record(first.submissionIds, {
        message: 'chat.model.started',
        usageSeq: i,
        model: 'fixture',
        provider: 'openai',
      })
    expect(pendingChatSteps(storage)).toBe(before.length + 513)
  })
  const unconfirmed = await readArchive(id)
  expect(unconfirmed.keys).toHaveLength(1)
  await evictDurableObject(stub)
  await runInDurableObject(stub, async (_agent, { storage }) => {
    for (const count of [513, 257, 1, 0]) {
      await archiveChatBatch(storage, env.ARCHIVE, id)
      expect(pendingChatSteps(storage)).toBe(count)
    }
    expect(recentChatSteps(storage)).toHaveLength(512)
    expect(Array.from(storage.kv.list({ prefix: 'kodama:chat-step:' }))).toHaveLength(512)
  })
  const { events, keys } = await readArchive(id)
  expect(keys).toHaveLength(4)
  expect(keys[0]).toBe(unconfirmed.keys[0])
  expect(events).toHaveLength(unconfirmed.events.length + 513)
  expect(events.slice(0, unconfirmed.events.length)).toEqual(unconfirmed.events)
  expect(events).toMatchObject(events.map((_, i) => ({ seq: i + 1 })))
})

it('does not recreate a deleted agent’s archive on a late alarm', async () => {
  const id = await newAgentId()
  await send(id, 'private-id')
  await holdStatus(id, 'deleting')
  await runInDurableObject(env.AGENTS.getByName(id), async (agent, { storage }) => {
    await setAlarm(storage, 'chat-archive', Date.now())
    await agent.alarm()
    expect(pendingChatSteps(storage)).toBeGreaterThan(0)
  })
  expect((await readArchive(id)).keys).toEqual([])
  expect(await messages(id)).toEqual([])
})

it('keeps duplicate chat seqs separate across DM and two work objects under the agent purge prefix', async () => {
  const id = await newAgentId()
  const workA = uuidv7()
  const workB = uuidv7()
  for (const [stub, namespace, workId] of [
    [env.AGENTS.getByName(id), id, undefined],
    [env.AGENTS.getByName(workObjectName(id, workA)), `${id}/work/${workA}`, workA],
    [env.AGENTS.getByName(workObjectName(id, workB)), `${id}/work/${workB}`, workB],
  ] as const) {
    await runInDurableObject(stub, async (_, { storage }) => {
      chatRecorder(storage, env)(
        [],
        { message: 'chat.mcp', taskId: 1 },
        { role: 'mcp', name: 'read', arguments: {}, result: 'same seq' },
      )
      await archiveChatBatch(storage, env.ARCHIVE, id, namespace, workId)
    })
  }
  const { objects } = await env.ARCHIVE.list({ prefix: `archive/${id}/` })
  const keys = objects.map((object) => object.key)
  expect(keys.some((key) => key.startsWith(`archive/${id}/messages/v1/`))).toBe(true)
  expect(keys.some((key) => key.startsWith(`archive/${id}/work/${workA}/messages/v1/`))).toBe(true)
  expect(keys.some((key) => key.startsWith(`archive/${id}/work/${workB}/messages/v1/`))).toBe(true)
  for (const [namespace, expectedWork] of [
    [`archive/${id}/messages/v1/`, undefined],
    [`archive/${id}/work/${workA}/messages/v1/`, workA],
    [`archive/${id}/work/${workB}/messages/v1/`, workB],
  ] as const) {
    const key = keys.find((item) => item.startsWith(namespace))
    if (key === undefined) throw new Error('Missing archive key')
    const object = await env.ARCHIVE.get(key)
    if (object === null) throw new Error('Missing archive object')
    const text = await new Response(object.body.pipeThrough(new DecompressionStream('gzip'))).text()
    const row = JSON.parse(text.trimEnd().split('\n')[0] ?? '{}')
    expect(row.agentId).toBe(id)
    expect(row.seq).toBe(1)
    if (expectedWork === undefined) expect(row.workId).toBeUndefined()
    else expect(row.workId).toBe(expectedWork)
  }
})
