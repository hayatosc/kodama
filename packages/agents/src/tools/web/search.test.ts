import { afterEach, expect, it, vi } from 'vite-plus/test'
import { nativeSearch, requireSearchCredential, searchRoute } from './search.ts'
import { readResponses } from './providers/openai.ts'
import { readMessages } from './providers/anthropic.ts'
import { readGoogle } from './providers/google.ts'

const models = [
  {
    provider: 'openai',
    api: 'openai-responses',
    baseUrl: 'https://api.openai.com/v1',
    id: 'current-model',
  },
  { provider: 'xai', api: 'openai-responses', baseUrl: 'https://api.x.ai/v1', id: 'current-model' },
  {
    provider: 'anthropic',
    api: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com',
    id: 'current-model',
  },
  {
    provider: 'deepseek',
    api: 'openai-completions',
    baseUrl: 'https://api.deepseek.com',
    id: 'deepseek-current',
  },
  {
    provider: 'google',
    api: 'google-generative-ai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    id: 'gemini/current',
  },
]
const response = {
  type: 'response.completed',
  response: {
    status: 'completed',
    output: [
      {
        type: 'web_search_call',
        status: 'completed',
        action: {
          type: 'search',
          query: 'question',
          sources: [{ url: 'https://example.org/#fragment', title: 'Source' }],
        },
      },
      { type: 'message', content: [{ type: 'output_text', text: 'Answer', annotations: [] }] },
    ],
    usage: { input_tokens: 8, output_tokens: 3 },
  },
}
const doneItems = response.response.output.map((item) => ({
  type: 'response.output_item.done',
  item,
}))
const receipt = {
  type: 'response.completed',
  response: { id: 'resp_1', usage: response.response.usage },
}
const messages = [
  { type: 'message_start', message: { usage: { input_tokens: 8 } } },
  {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'server_tool_use', id: 'search', name: 'web_search', input: {} },
  },
  {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'input_json_delta', partial_json: '{"query":"question"}' },
  },
  { type: 'content_block_stop', index: 0 },
  {
    type: 'content_block_start',
    index: 1,
    content_block: {
      type: 'web_search_tool_result',
      tool_use_id: 'search',
      content: [{ type: 'web_search_result', url: 'https://example.org/', title: 'Source' }],
    },
  },
  { type: 'content_block_stop', index: 1 },
  { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'Answer' } },
  { type: 'content_block_stop', index: 2 },
  {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn' },
    usage: { output_tokens: 3, server_tool_use: { web_search_requests: 1 } },
  },
  { type: 'message_stop' },
]
const google = {
  candidates: [
    {
      index: 0,
      content: { parts: [{ text: 'Answer' }] },
      finishReason: 'STOP',
      groundingMetadata: {
        webSearchQueries: ['question'],
        groundingChunks: [{ web: { uri: 'https://example.org/', title: 'Source' } }],
        searchEntryPoint: { renderedContent: '<script>SECRET SUGGESTIONS</script>' },
      },
    },
  ],
  usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 3 },
}
function stream(events: unknown[]) {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })
}
afterEach(() => vi.unstubAllGlobals())

it.each([
  receipt,
  { ...receipt, response: { ...receipt.response, status: 'completed', output: [] } },
  response,
])(
  'uses completed streaming items exactly once with or without a terminal output copy: %j',
  (terminal) => {
    const events = [
      {
        type: 'response.output_item.added',
        item: { type: 'web_search_call', status: 'in_progress' },
      },
      ...doneItems,
      terminal,
    ]
    expect(readResponses(events.map((event) => JSON.stringify(event)))).toEqual(
      readResponses([JSON.stringify(response)]),
    )
  },
)

it.each([
  [],
  [{ type: 'response.failed' }],
  [{ type: 'error' }],
  [{ type: 'response.incomplete' }],
  [{ type: 'response.completed', response: { status: 'incomplete', output: [] } }],
  [receipt, receipt],
  [receipt, ...doneItems],
])('does not trust streamed search results without a clean completion: %j', (...terminal) => {
  expect(() =>
    readResponses([...doneItems, ...terminal].map((event) => JSON.stringify(event))),
  ).toThrow('provider_response_invalid')
})

it.each([
  undefined,
  {},
  { type: 'search', queries: [] },
  { type: 'search', queries: [''] },
  { type: 'search', queries: 'question' },
  { type: 'search', queries: [null] },
  { type: 'search', query: '' },
  { type: 'search', query: null },
  { type: 'search', query: 1 },
  { type: 'search', query: '', queries: ['question'] },
  { type: 'search', query: 'question', queries: [] },
  { type: 'open_page', url: 'https://example.org/' },
  { type: 'find', url: 'https://example.org/', pattern: 'word' },
])('rejects Responses calls without actual query-search evidence: %j', (action) => {
  const event = {
    ...response,
    response: {
      ...response.response,
      output: [
        { type: 'web_search_call', status: 'completed', action },
        { type: 'message', content: [{ type: 'output_text', text: 'Answer', annotations: [] }] },
      ],
    },
  }
  expect(() => readResponses([JSON.stringify(event)])).toThrow('provider_response_invalid')
})

it.each(models.slice(0, 2))(
  'accepts completed $provider search evidence without optional query disclosure',
  async (model) => {
    const route = searchRoute(model)
    if (!route) throw new Error('Missing native route')
    const fetch = vi.fn(async () =>
      stream([
        {
          ...response,
          response: {
            ...response.response,
            output: [
              {
                type: 'web_search_call',
                status: 'completed',
                action: {
                  type: 'search',
                  sources: [{ url: 'https://example.org/', title: 'Source' }],
                },
              },
              ...response.response.output.slice(1),
            ],
          },
        },
      ]),
    )
    vi.stubGlobal('fetch', fetch)
    const result = await nativeSearch(
      route,
      model,
      'question',
      'fixture-key',
      new AbortController().signal,
      async () => {},
    )
    expect(result.result).toMatchObject({
      answer: 'Answer',
      sources: [{ url: 'https://example.org/', title: 'Source' }],
      searchCount: 1,
      countKind: 'search_calls',
    })
    expect(fetch).toHaveBeenCalledOnce()
  },
)

it.each([
  [
    'orphan delta',
    messages.filter((event) => !(event.type === 'content_block_start' && event.index === 2)),
  ],
  [
    'unclosed block',
    messages.filter((event) => !(event.type === 'content_block_stop' && event.index === 2)),
  ],
  [
    'missing result',
    messages.map((event) =>
      event.type === 'content_block_start' && event.index === 1
        ? {
            ...event,
            content_block: {
              type: 'server_tool_use',
              id: 'unmatched',
              name: 'web_search',
              input: {},
            },
          }
        : event,
    ),
  ],
  [
    'unknown result',
    messages.map((event) =>
      event.type === 'content_block_start' && event.index === 1
        ? { ...event, content_block: { ...event.content_block, tool_use_id: 'unknown' } }
        : event,
    ),
  ],
  [
    'wrong delta index',
    messages.map((event) =>
      event.type === 'content_block_delta' ? { ...event, index: 99 } : event,
    ),
  ],
] as const)('rejects malformed Messages lifecycle: %s', (_name, events) => {
  expect(() => readMessages(events.map((event) => JSON.stringify(event)))).toThrow(
    'provider_response_invalid',
  )
})

it.each(models)(
  'pins $provider transport, model, search evidence and nullable costs',
  async (model) => {
    const route = searchRoute(model)
    if (!route) throw new Error('Missing native route')
    const fetch = vi.fn(async () =>
      stream(
        route.dialect === 'google'
          ? [google]
          : route.dialect === 'responses'
            ? [response]
            : messages,
      ),
    )
    vi.stubGlobal('fetch', fetch)
    const before = vi.fn(async () => {})
    const result = await nativeSearch(
      route,
      model,
      'question',
      'fixture-key',
      new AbortController().signal,
      before,
    )
    expect(result).toMatchObject({
      model: model.id,
      provider: model.provider,
      result: {
        answer: 'Answer',
        sources: [{ url: 'https://example.org/', title: 'Source' }],
        searchCount: 1,
        inputTokens: 8,
        outputTokens: 3,
      },
    })
    expect(JSON.stringify(result)).not.toContain('SUGGESTIONS')
    expect(before).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledOnce()
    const call = vi.mocked(globalThis.fetch).mock.calls[0]
    expect(call?.[0]).not.toContain('fixture-key')
    expect(call?.[1]?.redirect).toBe('manual')
    const body = call?.[1]?.body
    if (typeof body !== 'string') throw new Error('Missing request body')
    expect(body).not.toMatch(/reasoning|thinking|history|memory/)
    const request: unknown = JSON.parse(body)
    if (route.dialect === 'google') {
      expect(call?.[0]).toBe(
        `${route.endpoint}/models/gemini%2Fcurrent:streamGenerateContent?alt=sse`,
      )
      expect(request).toEqual({
        contents: [{ role: 'user', parts: [{ text: 'question' }] }],
        tools: [{ google_search: {} }],
      })
    } else if (route.dialect === 'responses') {
      expect(request).toEqual({
        model: model.id,
        input: route.provider === 'openai' ? [{ role: 'user', content: 'question' }] : 'question',
        stream: true,
        store: false,
        tools: [{ type: 'web_search' }],
        tool_choice: 'required',
        include: ['web_search_call.action.sources'],
      })
    } else {
      const search = { type: 'web_search_20260209', name: 'web_search', max_uses: 3 }
      expect(request).toEqual({
        model: model.id,
        messages: [{ role: 'user', content: 'question' }],
        stream: true,
        max_tokens: 4_096,
        tools: [
          route.provider === 'anthropic' ? { ...search, allowed_callers: ['direct'] } : search,
        ],
      })
    }
    requireSearchCredential(route, 'api_key')
    if (model.provider !== 'openai')
      expect(() => requireSearchCredential(route, 'oauth_subscription')).toThrow(
        'unsupported_credential_kind',
      )
    expect(searchRoute(model, 'keyless')).toBeUndefined()
    expect(searchRoute({ ...model, baseUrl: 'https://proxy.example.org' })).toBeUndefined()
  },
)

it.each([400, 401, 404, 429, 500])(
  'never retries or falls back after native HTTP %i',
  async (status) => {
    const model = models[0]
    if (!model) throw new Error('Missing fixture')
    const route = searchRoute(model)
    if (!route) throw new Error('Missing fixture')
    const diagnostics = {}
    const fetch = vi.fn(async () => new Response('private provider error', { status }))
    vi.stubGlobal('fetch', fetch)
    await expect(
      nativeSearch(
        route,
        model,
        'q',
        'fixture',
        new AbortController().signal,
        async () => {},
        diagnostics,
      ),
    ).rejects.toThrow(status === 429 ? 'provider_rate_limited' : 'provider_failed')
    expect(diagnostics).toMatchObject({ provider: 'openai', status, stage: 'http' })
    expect(JSON.stringify(diagnostics)).not.toContain('private')
    expect(fetch).toHaveBeenCalledOnce()
  },
)

it.each([undefined, ''])('validates OpenAI search events with Content-Type %j', async (type) => {
  const model = models[0]
  if (!model) throw new Error('Missing fixture')
  const route = searchRoute(model)
  if (!route) throw new Error('Missing fixture')
  const reply = stream([...doneItems, receipt])
  if (type === undefined) reply.headers.delete('content-type')
  else reply.headers.set('content-type', type)
  const fetch = vi.fn(async () => reply)
  vi.stubGlobal('fetch', fetch)
  const diagnostics = {}
  const result = await nativeSearch(
    route,
    model,
    'q',
    'fixture',
    new AbortController().signal,
    async () => {},
    diagnostics,
  )
  expect(result.result).toEqual(readResponses([JSON.stringify(response)]))
  expect(diagnostics).toMatchObject({ contentType: 'missing', stage: 'complete', events: 3 })
  expect(fetch).toHaveBeenCalledOnce()
})

it('rejects non-stream bodies and incomplete OpenAI searches without Content-Type', async () => {
  const model = models[0]
  if (!model) throw new Error('Missing fixture')
  const route = searchRoute(model)
  if (!route) throw new Error('Missing fixture')
  for (const reply of [
    Response.json(response),
    new Response(`<html>\ndata: ${JSON.stringify(response)}\n\n</html>\n\n`),
    stream(doneItems),
    stream([doneItems[1], receipt]),
  ]) {
    reply.headers.delete('content-type')
    vi.stubGlobal('fetch', async () => reply)
    await expect(
      nativeSearch(route, model, 'q', 'fixture', new AbortController().signal, async () => {}),
    ).rejects.toThrow(/provider_response_invalid|search_not_performed/)
  }
})

it.each(models.slice(1))('still requires Content-Type for $provider', async (model) => {
  const route = searchRoute(model)
  if (!route) throw new Error('Missing fixture')
  const reply = stream([response])
  reply.headers.delete('content-type')
  vi.stubGlobal('fetch', async () => reply)
  const diagnostics = {}
  await expect(
    nativeSearch(
      route,
      model,
      'q',
      'fixture',
      new AbortController().signal,
      async () => {},
      diagnostics,
    ),
  ).rejects.toThrow('provider_response_invalid')
  expect(diagnostics).toMatchObject({ stage: 'content_type', contentType: 'missing' })
})

it.each([
  ['TEXT/PLAIN; charset=private', 'text/plain'],
  ['application/json', 'application/json'],
  ['application/private', 'other'],
] as const)(
  'classifies rejected Content-Type %s without copying arbitrary values',
  async (type, expected) => {
    const model = models[0]
    if (!model) throw new Error('Missing fixture')
    const route = searchRoute(model)
    if (!route) throw new Error('Missing fixture')
    const diagnostics = {}
    const headers = new Headers({ 'content-length': 'private' })
    if (type) headers.set('content-type', type)
    const cancel = vi.fn()
    vi.stubGlobal('fetch', async () => new Response(new ReadableStream({ cancel }), { headers }))
    await expect(
      nativeSearch(
        route,
        model,
        'private query',
        'private key',
        new AbortController().signal,
        async () => {},
        diagnostics,
      ),
    ).rejects.toThrow('provider_response_invalid')
    expect(cancel).toHaveBeenCalledOnce()
    expect(diagnostics).toEqual({
      provider: 'openai',
      api: 'responses',
      stage: 'content_type',
      status: 200,
      headersMs: expect.any(Number),
      contentType: expected,
      declaredBytes: null,
    })
  },
)

it('logs only a fixed error category when a provider fails inside a successful HTTP stream', async () => {
  const model = models[0]
  if (!model) throw new Error('Missing fixture')
  const route = searchRoute(model)
  if (!route) throw new Error('Missing fixture')
  const diagnostics = {}
  const fetch = vi.fn(async () =>
    stream([
      { type: 'response.failed', response: { error: { message: 'private provider detail' } } },
    ]),
  )
  vi.stubGlobal('fetch', fetch)
  await expect(
    nativeSearch(
      route,
      model,
      'private query',
      'fixture',
      new AbortController().signal,
      async () => {},
      diagnostics,
    ),
  ).rejects.toThrow('provider_response_invalid')
  expect(diagnostics).toEqual({
    provider: 'openai',
    api: 'responses',
    stage: 'parse',
    status: 200,
    contentType: 'text/event-stream',
    headersMs: expect.any(Number),
    declaredBytes: null,
    receivedBytes: expect.any(Number),
    events: 1,
    reason: 'stream_failure',
  })
  expect(fetch).toHaveBeenCalledOnce()
})

it('refuses partial and answer-only responses, and aborts before traffic', async () => {
  const model = models[0]
  if (!model) throw new Error('Missing fixture')
  const route = searchRoute(model)
  if (!route) throw new Error('Missing fixture')
  const fetch = vi.fn(async () =>
    stream([
      {
        ...response,
        response: { ...response.response, output: response.response.output.slice(1) },
      },
    ]),
  )
  vi.stubGlobal('fetch', fetch)
  await expect(
    nativeSearch(route, model, 'q', 'fixture', new AbortController().signal, async () => {}),
  ).rejects.toThrow('search_not_performed')
  fetch.mockImplementation(async () => stream([{ type: 'response.created' }]))
  await expect(
    nativeSearch(route, model, 'q', 'fixture', new AbortController().signal, async () => {}),
  ).rejects.toThrow('provider_response_invalid')
  fetch.mockClear()
  await expect(
    nativeSearch(route, model, 'q', 'fixture', AbortSignal.abort(), async () => {}),
  ).rejects.toThrow()
  expect(fetch).not.toHaveBeenCalled()
})

it('counts Gemini thinking tokens as output, as the other providers already do', () => {
  const thinking = { ...google, usageMetadata: { ...google.usageMetadata, thoughtsTokenCount: 5 } }
  expect(readGoogle([JSON.stringify(thinking)]).result).toMatchObject({
    inputTokens: 8,
    outputTokens: 8,
  })
  expect(readGoogle([JSON.stringify(google)]).result.outputTokens).toBe(3)
  expect(readGoogle([JSON.stringify({ ...google, usageMetadata: {} })]).result.outputTokens).toBe(
    null,
  )
})

it('takes Anthropic input tokens from the cumulative message_delta usage when it has them', () => {
  const final = messages.map((event) =>
    event.type === 'message_delta'
      ? { ...event, usage: { ...event.usage, input_tokens: 2048, output_tokens: 3 } }
      : event,
  )
  const read = (events: unknown[]) => readMessages(events.map((event) => JSON.stringify(event)))
  expect(read(final)).toMatchObject({ inputTokens: 2048, outputTokens: 3 })
  expect(read(messages)).toMatchObject({ inputTokens: 8, outputTokens: 3 })
})
