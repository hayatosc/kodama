import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { expect, it, vi } from 'vite-plus/test'
import { newAgentId, updateSettings } from '../testing/management.ts'
import { invokeTool, modelResponse, useMockModel, waitForAnswer } from '../testing/rpc.ts'
import { requestBody, toolCallResponse, toolResults } from '../testing/model.ts'
import { listPiEntryRecords } from '../testing/test-db.repository.ts'
import * as code from '../tools/code/execute.ts'
import { currentTimeTool } from '../tools/current-time.ts'

useMockModel()

it('preserves provider and user text in persistence and SSE, even when it matches a credential', async () => {
  const id = await newAgentId()
  const text = 'risk-assessment task-oriented xai-based-systems sk-provider123456 test-key'
  vi.mocked(globalThis.fetch).mockImplementation(async () => modelResponse(text))
  const events = await new Response(
    await exports.default.send(id, { requestId: 'unchanged-output', content: text }),
  ).text()
  expect(events).toContain(text)
  using snapshot = await exports.default.snapshot(id)
  expect(snapshot.snapshot.messages).toEqual([
    expect.objectContaining({ role: 'user', text }),
    expect.objectContaining({ role: 'assistant', text }),
  ])
})

it.each(['test-key', 'sk-request00000001', 'xai-request00000001'])(
  'preserves request ID identity for retries and lookup: %s',
  async (requestId) => {
    const id = await newAgentId()
    vi.mocked(globalThis.fetch).mockImplementation(async () => modelResponse('Hello'))
    const agent = env.AGENTS.getByName(id)
    const first = await agent.sendMessage({ requestId, content: 'Hello' })
    expect(await agent.sendMessage({ requestId, content: 'Hello' })).toBe(first)
    using submission = await exports.default.submission(id, requestId)
    expect(submission?.submission).toMatchObject({ id: first, requestId })
  },
)

it('preserves tool argument keys rather than guessing whether they contain credentials', async () => {
  const id = await newAgentId()
  vi.mocked(globalThis.fetch).mockImplementationOnce(async () =>
    toolCallResponse({ name: 'unknown_tool', arguments: { 'test-key': 'value' } }),
  )
  const events = await new Response(
    await exports.default.send(id, { requestId: 'unchanged-keys', content: 'Hello' }),
  ).text()
  expect(events).toContain('test-key')
  using report = await exports.default.diagnostics(id)
  expect(report.events.find((step) => step.message === 'chat.tool')).toMatchObject({
    tool: 'unknown',
    error: 'tool_unavailable',
  })
  expect(JSON.stringify(report)).not.toMatch(/unknown_tool|test-key/)
})

it('does not run a registered tool that the applied version does not enable', async () => {
  const id = await newAgentId()
  await updateSettings(id, { tools: [] })
  const execute = vi.spyOn(currentTimeTool, 'execute')
  let calls = 0
  vi.mocked(globalThis.fetch).mockImplementation(async () =>
    calls++ === 0
      ? toolCallResponse({ name: 'current_time', arguments: {} })
      : modelResponse('Done'),
  )

  await exports.default.sendMessage(id, { requestId: 'disabled-tool', content: 'Time?' })
  await waitForAnswer(id, 'disabled-tool')

  expect(execute).not.toHaveBeenCalled()
  expect(toolResults(requestBody(vi.mocked(globalThis.fetch).mock.calls[1]?.[1]))).toBe(1)
})

it('executes selected binary files through the real tool loop and persists downloadable outputs', async () => {
  const id = await newAgentId()
  await updateSettings(id, {
    tools: ['execute_code', 'list_artifacts', 'delete_artifact'],
    toolPolicy: { delete_artifact: 'allow' },
    memoryPolicy: { remember: true, extract: false },
  })
  const bytes = new Uint8Array([80, 75, 5, 6, ...Array.from({ length: 18 }, () => 0)])
  const file = await exports.default.uploadArtifact(id, {
    filename: 'source.zip',
    mediaType: 'application/zip',
    bytes,
  })
  vi.mocked(fetch).mockImplementationOnce(async () =>
    toolCallResponse({
      name: 'execute_code',
      arguments: {
        files: [file.artifactId],
        code: 'export default (_, files) => ({result:{copied:true},files:files.map(file=>({...file,filename:"copy.zip"}))})',
      },
    }),
  )
  await exports.default.sendMessage(id, {
    requestId: 'code-files',
    content: 'Copy the selected ZIP bytes',
  })
  await waitForAnswer(id, 'code-files')
  const output = (await exports.default.listArtifacts(id)).find(
    (item) => item.filename === 'copy.zip',
  )
  if (!output) throw new Error('Missing code output artifact')
  expect((await exports.default.downloadArtifact(id, output.artifactId)).bytes).toEqual(bytes)
  expect(requestBody(vi.mocked(fetch).mock.calls[1]?.[1])).toContain('copied')
  vi.mocked(fetch).mockImplementationOnce(async () =>
    toolCallResponse({ name: 'list_artifacts', arguments: {} }),
  )
  await exports.default.sendMessage(id, { requestId: 'list-files', content: 'List artifacts' })
  await waitForAnswer(id, 'list-files')
  expect(requestBody(vi.mocked(fetch).mock.calls.at(-1)?.[1])).toContain('copy.zip')
  vi.mocked(fetch).mockImplementationOnce(async () =>
    toolCallResponse({ name: 'delete_artifact', arguments: { artifactId: output.artifactId } }),
  )
  await exports.default.sendMessage(id, { requestId: 'delete-file', content: 'Delete the copy' })
  await waitForAnswer(id, 'delete-file')
  expect(await exports.default.listArtifacts(id)).toEqual([file])
})

it('retains artifact IDs and a bounded preview when a file run returns a large result', async () => {
  const id = await newAgentId()
  await updateSettings(id, {
    tools: ['execute_code'],
    memoryPolicy: { remember: true, extract: false },
  })
  const result: unknown = JSON.parse(
    await invokeTool(id, 'execute_code', {
      files: [],
      code: `export default () => ({
      result: 'start' + '🌳'.repeat(20_000) + 'finish',
      files: [{filename:'result.txt',mediaType:'text/plain',bytes:new Uint8Array([65])}]
    })`,
    }),
  )
  const files = await exports.default.listArtifacts(id)
  expect(files).toHaveLength(1)
  expect(result).toMatchObject({
    files,
    truncated: true,
    resultPreview: expect.stringMatching(/start.*finish/su),
  })
  expect(JSON.stringify(result)).not.toContain('�')
})

it('names the newest files when code asks for a file ID that does not exist', async () => {
  const id = await newAgentId()
  await updateSettings(id, {
    tools: ['execute_code'],
    memoryPolicy: { remember: true, extract: false },
  })
  for (const filename of ['old.txt', 'new.txt'])
    await exports.default.uploadArtifact(id, {
      filename,
      mediaType: 'text/plain',
      bytes: new Uint8Array([65]),
    })
  const reply = await invokeTool(id, 'execute_code', {
    files: ['01a2c592-aac3-707a-ba17-ee87bf901fe8'],
    code: 'export default () => 1',
  })
  expect(reply).toMatch(
    /artifact_unavailable: No file has the ID .*newest first: .*new.txt.*old.txt/,
  )
})

it('executes opted-in code through the real agent tool loop', async () => {
  const id = await newAgentId()
  await updateSettings(id, {
    tools: ['execute_code'],
    memoryPolicy: { remember: true, extract: false },
  })
  vi.mocked(fetch).mockImplementationOnce(async () =>
    toolCallResponse({
      name: 'execute_code',
      arguments: {
        code: 'export default (input: number[]) => ({ total: input.reduce((a, b) => a + b, 0) })',
        input: [20, 22],
      },
    }),
  )
  await exports.default.sendMessage(id, { requestId: 'code-enabled', content: 'Add these numbers' })
  await waitForAnswer(id, 'code-enabled')
  expect(JSON.parse(requestBody(vi.mocked(fetch).mock.calls[1]?.[1]))).toMatchObject({
    input: expect.arrayContaining([
      expect.objectContaining({
        type: 'function_call_output',
        output: expect.stringContaining('{"total":42}'),
      }),
    ]),
  })
})

it.each([
  { name: 'ASCII', text: 'x', count: 3 * 1024 * 1024 },
  { name: 'multibyte', text: 'あ', count: 1024 * 1024 },
  { name: 'JSON-escaped', text: '\u0000', count: 512 * 1024 },
])(
  'bounds $name code output before SQLite persistence using Pi defaults',
  async ({ text, count }) => {
    const id = await newAgentId()
    await updateSettings(id, {
      tools: ['execute_code'],
      memoryPolicy: { remember: true, extract: false },
    })
    expect(new TextEncoder().encode(JSON.stringify(text.repeat(count))).byteLength).toBeGreaterThan(
      2 * 1024 * 1024,
    )
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'execute_code',
        arguments: {
          code: 'export default ({ text, count }) => text.repeat(count)',
          input: { text, count },
        },
      }),
    )
    await exports.default.sendMessage(id, { requestId: 'large-code-output', content: 'Run code' })
    await waitForAnswer(id, 'large-code-output')
    expect(JSON.parse(requestBody(vi.mocked(fetch).mock.calls[1]?.[1]))).toMatchObject({
      input: expect.arrayContaining([
        expect.objectContaining({
          type: 'function_call_output',
          output: expect.stringContaining('Output truncated'),
        }),
      ]),
    })
    const rows = await runInDurableObject(env.AGENTS.getByName(id), (_instance, state) =>
      listPiEntryRecords(state.storage.sql),
    )
    const result = rows.find((row) => row.record.includes('"kind":"pi.tool-result"'))
    expect(result).toBeDefined()
    if (!result) throw new Error('Missing persisted tool result')
    expect(new TextEncoder().encode(result.record).byteLength).toBeLessThan(2 * 1024 * 1024)
    expect(JSON.parse(result.record)).toMatchObject({
      model: [expect.objectContaining({ toolName: 'execute_code', isError: false })],
      data: { diagnostics: [expect.objectContaining({ code: 'truncated', severity: 'warn' })] },
    })
  },
)

it.each(['disabled', 'denied'] as const)(
  'refuses %s code execution through the agent tool loop',
  async (mode) => {
    const id = await newAgentId()
    await updateSettings(id, {
      tools: mode === 'disabled' ? [] : ['execute_code'],
      toolPolicy: mode === 'denied' ? { execute_code: 'deny' } : {},
      memoryPolicy: { remember: true, extract: false },
    })
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'execute_code',
        arguments: { code: 'export default () => "should not run"' },
      }),
    )
    await exports.default.sendMessage(id, { requestId: 'code-refused', content: 'Run code' })
    await waitForAnswer(id, 'code-refused')
    expect(JSON.parse(requestBody(vi.mocked(fetch).mock.calls[1]?.[1]))).toMatchObject({
      input: expect.arrayContaining([
        expect.objectContaining({
          type: 'function_call_output',
          output: expect.stringContaining(
            mode === 'disabled'
              ? 'Tool execute_code is not available'
              : 'tool execute_code is denied',
          ),
        }),
      ]),
    })
  },
)

it.each(['deny', 'ask'] as const)(
  'honors a pending %s before executing already requested code',
  async (policy) => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const create = code.createCodeExecutor
    vi.spyOn(code, 'createCodeExecutor').mockImplementation((...args) => {
      const execute = create(...args)
      return async (...call) => {
        entered.resolve()
        await release.promise
        return execute(...call)
      }
    })
    const id = await newAgentId()
    await updateSettings(id, { tools: ['execute_code'] })
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'execute_code',
        arguments: { code: 'export default () => 114137 + 23' },
      }),
    )
    await exports.default.sendMessage(id, { requestId: 'busy-code', content: 'Run code' })
    await entered.promise
    try {
      expect((await updateSettings(id, { toolPolicy: { execute_code: policy } })).apply.state).toBe(
        'pending',
      )
      expect(
        (await updateSettings(id, { toolPolicy: { execute_code: 'allow' } })).apply.state,
      ).toBe('pending')
    } finally {
      release.resolve()
    }
    await waitForAnswer(id, 'busy-code')
    expect(requestBody(vi.mocked(fetch).mock.calls[1]?.[1])).not.toContain('114160')
    expect(requestBody(vi.mocked(fetch).mock.calls[1]?.[1])).toContain(
      policy === 'deny' ? 'tool execute_code is denied' : 'approval_required',
    )
  },
)
