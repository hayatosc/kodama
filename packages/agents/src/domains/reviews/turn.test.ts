import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import type { ReviewTurnRequest } from '../../protocol.ts'
import { requestBody, textResponse } from '../../testing/model.ts'
import { rpcRejection } from '../../testing/rpc.ts'
import * as modelCatalog from '../model-catalog/models.ts'
import { reviewTurn } from './turn.ts'

const meta = { provider: 'meta', modelId: 'muse-ember-1.1' }
const secret = 'test-meta-credential'
const read = {
  name: 'read',
  description: 'Read a tracked file',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
}
const request: ReviewTurnRequest = {
  ...meta,
  systemPrompt: 'Review the change.',
  messages: [{ role: 'user', content: 'Check the offset.', timestamp: 1 }],
  tools: [read],
}

const workerEnv = { ...env, CLI_TOKEN: '' } as const
const turn = (input: unknown, settings = meta) =>
  reviewTurn(workerEnv, input, 'review-test-session', settings)

beforeEach(async () => {
  await exports.default.setReviewSettings(meta)
  await exports.default.putCredential({ requestId: 'review-meta', provider: 'meta', secret })
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => textResponse('Done'))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('uses the registered Meta credential for a high-thinking Pi turn and replays the signed tool exchange without an agent', async () => {
  const reasoning = { type: 'reasoning', id: 'rs_test', summary: [], encrypted_content: 'opaque' }
  const call = {
    type: 'function_call',
    id: 'fc_test',
    call_id: 'call_test',
    name: 'read',
    arguments: JSON.stringify({ path: 'index.ts' }),
    status: 'completed',
  }
  const events = [
    { type: 'response.created', response: { id: 'resp_test' } },
    { type: 'response.output_item.done', output_index: 0, item: reasoning },
    { type: 'response.output_item.done', output_index: 1, item: call },
    {
      type: 'response.completed',
      response: {
        id: 'resp_test',
        status: 'completed',
        output: [reasoning, call],
        usage: { input_tokens: 6, output_tokens: 4, total_tokens: 10 },
      },
    },
  ]
  vi.mocked(fetch).mockResolvedValueOnce(
    new Response(
      events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
      { headers: { 'Content-Type': 'text/event-stream' } },
    ),
  )
  const reply = await turn(request)
  expect(reply).toMatchObject({
    role: 'assistant',
    provider: meta.provider,
    model: meta.modelId,
    stopReason: 'toolUse',
    usage: { input: 6, output: 4, totalTokens: 10 },
    content: [
      { type: 'thinking', thinkingSignature: JSON.stringify(reasoning) },
      { type: 'toolCall', id: 'call_test|fc_test', name: 'read', arguments: { path: 'index.ts' } },
    ],
  })
  expect(JSON.stringify(reply)).not.toContain(secret)
  const first = vi.mocked(fetch).mock.calls[0]
  if (!first) throw new Error('No model request')
  const [url, init] = first
  const sent = new Request(url, init)
  expect(sent.url).toBe('https://api.meta.ai/v1/responses')
  expect(sent.headers.get('authorization')).toBe(`Bearer ${secret}`)
  const model = modelCatalog.createAgentModels().getModel(meta.provider, meta.modelId)
  if (!model) throw new Error('Missing review model')
  expect(await sent.json()).toMatchObject({
    max_output_tokens: model.maxTokens,
    model: meta.modelId,
    reasoning: { effort: 'high' },
    tools: [read],
    input: [{ role: 'developer', content: request.systemPrompt }, { role: 'user' }],
  })
  const next = await turn({
    ...request,
    messages: [
      ...request.messages,
      reply,
      {
        role: 'toolResult',
        toolCallId: 'call_test|fc_test',
        toolName: 'read',
        content: [{ type: 'text', text: 'const offset = 1' }],
        isError: false,
        timestamp: 2,
      },
    ],
  })
  expect(next.content).toMatchObject([{ type: 'text', text: 'Done' }])
  const body = requestBody(vi.mocked(fetch).mock.calls[1]?.[1])
  expect(body).toContain(reasoning.encrypted_content)
  expect(body).toContain('function_call_output')
  expect(body).toContain('const offset = 1')
  expect(await exports.default.listAgents()).toEqual([])
})

it.each([
  { batch: true, thinkingLevelMap: {}, maxTokens: 16384, effort: 'low', cap: 16384 },
  { thinkingLevelMap: {}, maxTokens: 16384, effort: 'low', cap: 8192 },
  { thinkingLevelMap: { low: null }, maxTokens: 4096, effort: 'high', cap: 4096 },
  {
    thinkingLevelMap: { low: null, high: null, off: null },
    maxTokens: 0,
    effort: undefined,
    cap: 8192,
  },
])(
  'uses $effort reasoning and a $cap token cap for low-cost turns',
  async ({ batch, effort, cap, ...limits }) => {
    const create = modelCatalog.createAgentModels
    vi.spyOn(modelCatalog, 'createAgentModels').mockImplementationOnce((credentials) => {
      const models = create(credentials)
      const model = models.getModel(meta.provider, meta.modelId)
      if (!model) throw new Error('Missing test model')
      vi.spyOn(models, 'getModel').mockReturnValue({ ...model, ...limits })
      return models
    })
    await reviewTurn(
      workerEnv,
      request,
      'review-test-session',
      meta,
      batch ? 'batch' : 'incremental',
    )
    const sent = vi.mocked(fetch).mock.calls[0]
    if (!sent) throw new Error('No model request')
    const body = await new Request(...sent).json()
    expect(body).toHaveProperty('max_output_tokens', cap)
    if (effort) expect(body).toHaveProperty('reasoning.effort', effort)
    else expect(body).not.toHaveProperty('reasoning.effort')
  },
)

it('checks the pinned selection instead of the live setting on every turn', async () => {
  const openai = { provider: 'openai', modelId: 'gpt-4o-mini' }
  await exports.default.setReviewSettings(openai)
  for (const change of [openai, { provider: openai.provider }, { modelId: openai.modelId }]) {
    expect(await rpcRejection(turn({ ...request, ...change }))).toContain('review_model_mismatch')
  }
  expect(fetch).not.toHaveBeenCalled()
  expect(await turn(request)).toMatchObject({ provider: meta.provider, model: meta.modelId })
})

it('never falls back to ambient provider credentials', async () => {
  const openai = { provider: 'openai', modelId: 'gpt-4o-mini' }
  vi.stubEnv('OPENAI_API_KEY', 'ambient-test-key')
  expect(await rpcRejection(turn({ ...request, ...openai }, openai))).toContain(
    'review_turn_failed',
  )
  expect(fetch).not.toHaveBeenCalled()
})

it('logs the HTTP status without forwarding provider diagnostics or credentials on failure', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(fetch).mockResolvedValueOnce(
    Response.json({ error: { message: secret } }, { status: 401 }),
  )
  const error = await rpcRejection(turn(request))
  expect(error).toContain('review_turn_failed')
  expect(error).not.toContain(secret)
  expect(log).toHaveBeenCalledWith('Review inference failed', {
    ...meta,
    status: 401,
    reason: 'error',
  })
  expect(JSON.stringify(log.mock.calls)).not.toContain(secret)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('rejects malformed, oversized or over-specified turns before inference', async () => {
  for (const invalid of [
    { apiKey: secret },
    { systemPrompt: ' ' },
    { systemPrompt: 'x'.repeat(64_001) },
    { messages: [] },
    { messages: Array.from({ length: 513 }, () => request.messages[0]) },
    { messages: [{ role: 'user', content: 1, timestamp: 1 }] },
    { messages: [{ role: 'assistant', content: [], timestamp: 1 }] },
    { messages: [{ role: 'toolResult', toolName: 'read', content: 'not blocks', timestamp: 1 }] },
    {
      messages: [
        { role: 'system', content: '', timestamp: 1, toolsAdded: [{ ...read, name: 'shell' }] },
      ],
    },
    { tools: [{ ...read, name: 'shell' }] },
    { tools: [read, read] },
    { tools: [{ ...read, parameters: [] }] },
    { tools: [{ ...read, parameters: { type: 'object', properties: [] } }] },
  ]) {
    expect(await rpcRejection(turn({ ...request, ...invalid }))).toContain('review_turn_invalid')
  }
  expect(fetch).not.toHaveBeenCalled()
})
