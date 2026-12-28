import { env, exports } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { recordNotification } from '../src/agent/notifications.service.ts'
import { openLocalDb } from '../src/agent/local-db/local.ts'
import { expect, it } from 'vite-plus/test'
import { newAgentId, seedOnce } from '../src/testing/management.ts'
import { decodeEvents, useMockModel, waitForAnswer } from '../src/testing/rpc.ts'
import { commandRequest, toCommand } from './command.ts'
import { handleCli } from './handler.ts'

useMockModel()

it('uses ordinary sends for replies without a UI delivery ledger', async () => {
  const post = (path: string, body?: unknown) =>
    handleCli(
      new Request(`http://localhost/cli/${path}`, {
        method: 'POST',
        headers: { authorization: 'Bearer test-token' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      'test-token',
      exports.default,
      exports.default,
    )
  expect(
    (
      await post('credentials/add', {
        requestId: 'round-trip-key',
        provider: 'openai',
        secret: 'round-trip-test-key',
      })
    ).status,
  ).toBe(200)
  const agent = await (
    await post('create', {
      requestId: 'round-trip-create',
      displayName: 'Round trip',
    })
  ).json<{ agentId: string }>()
  const input = {
    requestId: 'round-trip-1',
    whenBusy: 'followUp',
    content: 'Hello',
  }
  const receipt = async (response: Response, requestId: string) => {
    expect(response.status).toBe(200)
    const events = decodeEvents(await response.text())
    expect(events[0]).toMatchObject({ type: 'accepted', data: { requestId } })
    const last = events.at(-1)
    expect(last).toMatchObject({ type: 'submission', data: { record: { status: 'done' } } })
    return last?.data
  }
  const first = await post(`send/${agent.agentId}`, input)
  const replay = await post(`send/${agent.agentId}`, input)
  const [original, repeated] = await Promise.all([
    receipt(first, input.requestId),
    receipt(replay, input.requestId),
  ])
  expect(repeated).toEqual(original)
  await waitForAnswer(agent.agentId, input.requestId)
  for (const removed of ['owner-reply', 'deliveries', 'delivery-report'])
    expect((await post(`${removed}/${agent.agentId}`, input)).status).toBe(404)
  const second = {
    requestId: 'round-trip-2',
    whenBusy: 'steer',
    content: 'Thanks',
  }
  await receipt(await post(`send/${agent.agentId}`, second), second.requestId)
  await waitForAnswer(agent.agentId, second.requestId)
  expect((await post(`attention/${agent.agentId}`)).status).toBe(200)
  expect(
    (
      await handleCli(
        new Request(`http://localhost/cli/send/${agent.agentId}`, {
          method: 'POST',
          headers: { authorization: 'Bearer impostor' },
          body: JSON.stringify(second),
        }),
        'test-token',
        exports.default,
        exports.default,
      )
    ).status,
  ).toBe(401)
})

it('creates and addresses an agent by ID before seed', async () => {
  const post = (path: string, body?: unknown) =>
    handleCli(
      new Request(`http://localhost/cli/${path}`, {
        method: 'POST',
        headers: { authorization: 'Bearer test-token' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      'test-token',
      exports.default,
      exports.default,
    )
  expect((await exports.default.getMainAgent()).agentId).toBeUndefined()
  const added = await post('credentials/add', {
    requestId: 'create-first-key',
    provider: 'openai',
    secret: 'create-first-test-key',
  })
  expect(added.status).toBe(200)
  const created = await post('create', {
    requestId: 'create-first',
    displayName: 'Before seed',
  })
  expect(created.status).toBe(200)
  const { agentId } = await created.json<{ agentId: string }>()
  expect((await post(`snapshot/${agentId}`)).status).toBe(200)
  const sent = await post(`send/${agentId}`, { requestId: 'before-seed-send', content: 'Hello' })
  expect(sent.status).toBe(200)
  expect(await sent.text()).toContain('Hello from Kodama')
  expect((await post(`cancel/${agentId}`)).status).toBe(200)
})

it('uploads arbitrary binary data and downloads it only as a non-executable attachment', async () => {
  const owner = await newAgentId()
  const call = (action: string, body: BodyInit, headers: Record<string, string> = {}) =>
    handleCli(
      new Request(`http://localhost/cli/artifact-${action}/${owner}`, {
        method: 'POST',
        headers: { authorization: 'Bearer test-token', ...headers },
        body,
      }),
      'test-token',
      exports.default,
      exports.default,
    )
  const bytes = new Uint8Array([80, 75, 5, 6, 0, 255, 128])
  const form = new FormData()
  form.set('filename', 'data.zip')
  form.set('mediaType', 'application/zip')
  form.set('file', new Blob([bytes]))
  const uploaded = await call('upload', form)
  expect(uploaded.status).toBe(200)
  const file: { artifactId: string } = await uploaded.json()
  expect(await (await call('list', '{}')).json()).toMatchObject([
    { artifactId: file.artifactId, filename: 'data.zip', size: bytes.length },
  ])
  const download = await call('download', JSON.stringify({ artifactId: file.artifactId }))
  expect(new Uint8Array(await download.arrayBuffer())).toEqual(bytes)
  expect(download.headers.get('content-type')).toBe('application/octet-stream')
  expect(download.headers.get('content-disposition')).toContain('attachment')
  expect(download.headers.get('x-content-type-options')).toBe('nosniff')
  expect(download.headers.get('content-security-policy')).toContain('sandbox')
  const html = new FormData()
  html.set('filename', 'active.html')
  html.set('mediaType', 'text/html')
  html.set('file', new Blob(['<script>throw new Error("never rendered")</script>']))
  const active: { artifactId: string } = await (await call('upload', html)).json()
  const safe = await call('download', JSON.stringify({ artifactId: active.artifactId }))
  expect(safe.headers.get('content-type')).toBe('application/octet-stream')
  expect(safe.headers.get('content-disposition')).toContain('attachment')
  expect(
    await (await call('delete', JSON.stringify({ artifactId: file.artifactId }))).json(),
  ).toEqual({ deleted: true })
})

it('rejects oversized upload streams before multipart decoding', async () => {
  const owner = await newAgentId()
  const response = await handleCli(
    new Request(`http://localhost/cli/artifact-upload/${owner}`, {
      method: 'POST',
      headers: { authorization: 'Bearer test-token' },
      body: new Uint8Array(10 * 1024 * 1024 + 64 * 1024 + 1),
    }),
    'test-token',
    exports.default,
    exports.default,
  )
  expect(response.status).toBe(400)
  expect(await exports.default.listArtifacts(owner)).toEqual([])
})

it('rejects malformed UTF-8 and bounds authenticated MCP streams before parsing JSON', async () => {
  const json = JSON.stringify({ operation: 'add', name: '茶', endpoint: 'https://example.com/mcp' })
  const encoder = new TextEncoder()
  const bytes = encoder.encode(json + ' '.repeat(65_536 - encoder.encode(json).byteLength))
  const post = (body: BodyInit) =>
    handleCli(
      new Request('http://localhost/cli/mcp/manage', {
        method: 'POST',
        headers: { authorization: 'Bearer test-token' },
        body,
      }),
      'test-token',
      exports.default,
      exports.default,
    )
  const malformed = bytes.slice()
  malformed[encoder.encode(json.slice(0, json.indexOf('茶'))).byteLength] = 0xff
  const rejected = await post(malformed)
  expect(rejected.status).toBe(400)
  expect(await rejected.json()).toEqual({ error: 'mcp_management_failed' })
  expect((await post(bytes)).status).toBe(200)
  let reads = 0
  let cancelled = false
  const overflow = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        reads++
        if (reads === 1) controller.enqueue(bytes)
        else if (reads === 2) controller.enqueue(encoder.encode(' '))
        else controller.close()
      },
      cancel() {
        cancelled = true
      },
    },
    { highWaterMark: 0 },
  )
  const response = await post(overflow)
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ error: 'mcp_management_failed' })
  expect(reads).toBe(2)
  expect(cancelled).toBe(true)
})

it('authenticates inbox reads and exact acknowledgements and validates their request bodies', async () => {
  const id = await newAgentId()
  await runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
    recordNotification(
      await openLocalDb(state.storage),
      {
        source: 'schedule',
        sourceId: 'cli-execution',
        outcome: 'succeeded',
        summary: 'Completed.',
        artifactIds: [],
      },
      Date.now(),
    )
  })
  const post = (action: string, body: unknown, token = 'test-token') =>
    handleCli(
      new Request(`http://localhost/cli/${action}/${id}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      }),
      'test-token',
      exports.default,
      exports.default,
    )
  expect((await post('notifications', {}, 'wrong-token')).status).toBe(401)
  expect(await (await post('notifications', { unreadOnly: true })).json()).toMatchObject({
    notifications: [{ seq: 1, readAt: null }],
  })
  expect(await (await post('notification-read', { seq: 1 })).json()).toEqual({ found: true })
  expect(await (await post('notification-read', { seq: 1 })).json()).toEqual({ found: true })
  expect(await (await post('notifications', { unreadOnly: true })).json()).toEqual({
    notifications: [],
  })
  expect(await (await post('notification-read', { seq: 99 })).json()).toEqual({ found: false })
  for (const body of [{ limit: 101 }, { before: 0 }, { after: 1 }])
    expect((await post('notifications', body)).status).toBe(400)
  for (const body of [{ seq: 0 }, { through: 1 }, { seq: 1, readAt: 123 }])
    expect((await post('notification-read', body)).status).toBe(400)
})

it('enables and disables optional tools through versioned configuration without losing credentials', async () => {
  const id = await newAgentId()
  const before = await exports.default.getConfig(id)
  for (const tools of [['contact_agent'], []]) {
    const response = await handleCli(
      new Request(`http://localhost/cli/tools/${id}`, {
        method: 'POST',
        headers: { authorization: 'Bearer test-token' },
        body: JSON.stringify({ requestId: `tools-${tools.length}`, tools }),
      }),
      'test-token',
      exports.default,
      exports.default,
    )
    expect(response.status).toBe(200)
    const current = await exports.default.getConfig(id)
    expect(current.settings.tools).toEqual(tools)
    expect(current.settings.model).toEqual(before.settings.model)
  }
})

it('keeps a retryable tools edit on its original agent when its name is reused', async () => {
  const first = await newAgentId()
  const second = await newAgentId()
  const displayName = 'movable-tools-target'
  const post = (ref: string, expectedVersion?: number) =>
    handleCli(
      new Request(`http://localhost/cli/tools/${ref}`, {
        method: 'POST',
        headers: { authorization: 'Bearer test-token' },
        body: JSON.stringify({ requestId: 'edit', expectedVersion, tools: ['current_time'] }),
      }),
      'test-token',
      exports.default,
      exports.default,
    )
  await exports.default.renameAgent(first, { displayName })
  for (const ref of [displayName, first.slice(0, -1)]) expect((await post(ref, 1)).status).toBe(400)
  expect(await (await post(first, 1)).json()).toMatchObject({ version: 2 })
  await exports.default.renameAgent(first, { displayName: 'Another name' })
  await exports.default.renameAgent(second, { displayName })
  expect(await (await post(first, 1)).json()).toMatchObject({ version: 2 })
  expect((await post(displayName, 1)).status).toBe(400)
  expect((await exports.default.getConfig(second)).version).toBe(1)
  expect(await (await post(second.slice(0, -1))).json()).toMatchObject({ version: 2 })
  expect((await exports.default.getConfig(second)).settings.tools).toEqual(['current_time'])
})

it('replays the exact tools edit from its original version, even after a later config change', async () => {
  const id = await newAgentId()
  const post = (tools: string[], requestId = 'tools-retry') => {
    const command = toCommand({
      positionals: ['tools', id, ...tools],
      values: { 'request-id': requestId, 'expected-version': '1' },
    })
    if (command.action !== 'tools') throw new Error('Expected tools command')
    const { url, init } = commandRequest(command, 'test-token')
    return handleCli(
      new Request(url, { ...init, redirect: 'manual' }),
      'test-token',
      exports.default,
      exports.default,
    )
  }
  const edit = ['contact_agent']
  expect(await (await post(edit)).json()).toMatchObject({ version: 2 })
  expect(await (await post(edit)).json()).toMatchObject({ version: 2 })
  const v2 = await exports.default.getConfig(id)
  await exports.default.updateConfig(id, {
    requestId: 'later-config',
    expectedVersion: 2,
    settings: { ...v2.settings, description: 'Changed later' },
  })
  expect(await (await post(edit)).json()).toMatchObject({ version: 2 })
  expect((await post([])).ok).toBe(false)
  expect(await (await post(edit, 'new-stale-edit')).text()).toContain('version_conflict:')
  expect(await exports.default.getConfig(id)).toMatchObject({
    version: 3,
    settings: { tools: edit, description: 'Changed later' },
  })
})

it('authenticates the CLI adapter and sends through real Durable Object RPC', async () => {
  const agentId = await newAgentId()
  const url = `http://localhost/cli/send/${agentId}`
  const message = { requestId: 'cli-send', content: 'Hello from CLI' }
  const denied = await handleCli(
    new Request(url, { method: 'POST' }),
    'test-token',
    exports.default,
    exports.default,
  )
  expect(denied.status).toBe(401)
  expect((await exports.default.snapshot(agentId)).snapshot.messages).toEqual([])
  const response = await handleCli(
    new Request(url, {
      method: 'POST',
      headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
      body: JSON.stringify(message),
    }),
    'test-token',
    exports.default,
    exports.default,
  )
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('text/event-stream')
  const events = decodeEvents(await response.text())
  expect(events.at(-1)).toMatchObject({ type: 'submission', data: { record: { status: 'done' } } })
  expect(JSON.stringify(events)).toContain('Hello from Kodama')
  const snapshot = await handleCli(
    new Request(`http://localhost/cli/snapshot/${agentId}`, {
      method: 'POST',
      headers: { authorization: 'Bearer test-token' },
    }),
    'test-token',
    exports.default,
    exports.default,
  )
  expect(await snapshot.text()).toContain('Hello from CLI')
  const cancelled = await handleCli(
    new Request(`http://localhost/cli/cancel/${agentId}`, {
      method: 'POST',
      headers: { authorization: 'Bearer test-token' },
    }),
    'test-token',
    exports.default,
    exports.default,
  )
  expect(await cancelled.json()).toEqual({ cancelled: true })
  const move = (action: string) =>
    handleCli(
      new Request(`http://localhost/cli/${action}/${agentId}`, {
        method: 'POST',
        headers: { authorization: 'Bearer test-token' },
      }),
      'test-token',
      exports.default,
      exports.default,
    )
  expect(await (await move('pause')).json()).toMatchObject({ agentId, status: 'paused' })
  expect(await (await move('resume')).json()).toMatchObject({ agentId, status: 'active' })
})

it('rejects malformed CLI input before RPC admission', async () => {
  const response = await handleCli(
    new Request('http://localhost/cli/send/test', {
      method: 'POST',
      headers: { authorization: 'Bearer test-token' },
      body: '{}',
    }),
    'test-token',
    exports.default,
    exports.default,
  )
  expect(response.status).toBe(400)
})

it('reuses the single installation through authenticated CLI access and resolves the main agent by ID', async () => {
  const initial = await seedOnce()
  const post = (path: string, body?: unknown) =>
    handleCli(
      new Request(`http://localhost/cli/${path}`, {
        method: 'POST',
        headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      'test-token',
      exports.default,
      exports.default,
    )
  const seeded = await (await post('seed')).json()
  expect(seeded).toEqual(initial)
  const sent = await post(`send/${(await exports.default.getMainAgent()).agentId}`, {
    requestId: 'by-id',
    content: 'Hello',
  })
  expect(sent.status).toBe(200)
  expect(JSON.stringify(decodeEvents(await sent.text()))).toContain('Hello from Kodama')
  const unknown = await post('snapshot/ffffffff-ffff-7fff-8fff-ffffffffffff')
  expect(unknown.status).toBe(400)
})

it.each([
  ['a same-length token', 'Bearer test-tokeN'],
  ['another scheme', 'Basic test-token'],
  ['no header', undefined],
])('refuses %s before reading the request', async (_name, authorization) => {
  const response = await handleCli(
    new Request('http://localhost/cli/list', {
      method: 'POST',
      headers: authorization === undefined ? {} : { authorization },
    }),
    'test-token',
    exports.default,
    exports.default,
  )
  expect(response.status).toBe(401)
})

it('runs and reads the consistency report, and refuses unknown MCP routes', async () => {
  const post = (path: string, body?: string) =>
    handleCli(
      new Request(`http://localhost/cli/${path}`, {
        method: 'POST',
        headers: { authorization: 'Bearer test-token' },
        ...(body === undefined ? {} : { body }),
      }),
      'test-token',
      exports.default,
      exports.default,
    )
  const checked = await post('consistency/check')
  expect(checked.status).toBe(200)
  expect(await checked.json()).toMatchObject({
    counts: expect.any(Object),
    failed: expect.any(Array),
  })
  const read = await post('consistency')
  expect(read.status).toBe(200)
  expect(await read.json()).toMatchObject({ counts: expect.any(Object), failed: expect.any(Array) })

  const unknown = await post('mcp/other', '{}')
  expect(unknown.status).toBe(404)
})
