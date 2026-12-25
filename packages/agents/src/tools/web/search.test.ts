import { builtinModels } from '@earendil-works/pi-ai/providers/all'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import {
  chooseSearchModel,
  nativeSearch,
  nativeSearchProviders,
  requireSearchCredential,
  searchRoute,
} from './search.ts'
import { readResponses, responsesRequest } from './providers/openai.ts'
import { messagesRequest, messagesThinking, readMessages } from './providers/anthropic.ts'
import { googleRequest, readGoogle } from './providers/google.ts'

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

it.each([0, 1])(
  'keeps streamed items missing from a partial terminal snapshot (kind %i)',
  (index) => {
    const terminal = {
      ...response,
      response: { ...response.response, output: response.response.output.slice(index, index + 1) },
    }
    expect(readResponses([...doneItems, terminal].map((event) => JSON.stringify(event)))).toEqual(
      readResponses([JSON.stringify(response)]),
    )
  },
)

const openPage = {
  type: 'web_search_call',
  id: 'ws_open',
  status: 'completed',
  action: { type: 'open_page', url: 'https://page.example.org/' },
}
const findInPage = {
  ...openPage,
  id: 'ws_find',
  action: { type: 'find_in_page', url: 'https://page.example.org/', pattern: 'private pattern' },
}

it.each(['full', 'partial', 'streamed'])(
  'keeps query evidence alongside page actions with a %s terminal snapshot',
  async (snapshot) => {
    const model = models[0]
    if (!model) throw new Error('Missing fixture')
    const route = searchRoute(model)
    if (!route) throw new Error('Missing fixture')
    const [search, message] = response.response.output
    const items = [{ ...search, id: 'ws_search' }, openPage, findInPage, message]
    const output = snapshot === 'full' ? items : snapshot === 'partial' ? items.slice(1) : []
    const reply = stream([
      ...items.map((item) => ({ type: 'response.output_item.done', item })),
      { ...response, response: { ...response.response, output } },
    ])
    reply.headers.delete('content-type')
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
    expect(diagnostics).toMatchObject({
      stage: 'complete',
      actions: { search: 1, open_page: 1, find_in_page: 1 },
    })
    expect(JSON.stringify(diagnostics)).not.toMatch(/page\.example|private pattern/)
    expect(fetch).toHaveBeenCalledOnce()
  },
)

it.each([
  { ...openPage, status: 'failed' },
  { ...findInPage, status: 'incomplete' },
  { ...openPage, action: { type: 'unknown' } },
])('rejects unsuccessful or unknown page actions even alongside a valid search: %j', (page) => {
  const terminal = {
    ...response,
    response: { ...response.response, output: [...response.response.output, page] },
  }
  expect(() => readResponses([JSON.stringify(terminal)])).toThrow('provider_response_invalid')
})

it.each(['response.completed', 'response.done'])(
  'reads text and citations streamed separately before %s',
  (type) => {
    const events = [
      doneItems[0],
      { type: 'response.output_text.delta', delta: '回答' },
      { type: 'response.output_text.delta', delta: 'です' },
      {
        type: 'response.output_text.annotation.added',
        annotation: {
          type: 'url_citation',
          url_citation: { url: 'https://example.org/citation', title: 'Citation' },
        },
      },
      { ...receipt, type },
    ]
    const read = (items: unknown[]) => readResponses(items.map((item) => JSON.stringify(item)))
    expect(read(events)).toMatchObject({
      answer: '回答です',
      searchCount: 1,
      sources: [
        { url: 'https://example.org/', title: 'Source' },
        { url: 'https://example.org/citation', title: 'Citation' },
      ],
    })
    expect(read([...events.slice(0, -1), response])).toMatchObject({
      answer: 'Answer',
      searchCount: 1,
      sources: expect.arrayContaining([{ url: 'https://example.org/citation', title: 'Citation' }]),
    })
    expect(() => read(events.slice(1))).toThrow('search_not_performed')
    expect(() => read(events.slice(0, -1))).toThrow('provider_response_invalid')
  },
)

it.each([
  [],
  [{ type: 'response.failed' }],
  [{ type: 'error' }],
  [{ type: 'response.incomplete' }],
  [{ type: 'response.completed', response: { status: 'incomplete', output: [] } }],
  [receipt, receipt],
  [{ ...receipt, type: 'response.done', response: { status: 'incomplete' } }],
  [receipt, { type: 'response.output_text.delta', delta: 'unexpected' }],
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
  openPage.action,
  findInPage.action,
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
    'contradictory stop reasons',
    [
      ...messages.slice(0, -1),
      { type: 'message_delta', delta: { stop_reason: 'max_tokens' } },
      { type: 'message_stop' },
    ],
  ],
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

it('accepts cumulative usage across multiple message deltas without losing earlier counts', () => {
  const events = [
    ...messages.slice(0, -2),
    {
      type: 'message_delta',
      delta: {},
      usage: { input_tokens: 10, output_tokens: 2, server_tool_use: { web_search_requests: 2 } },
    },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
    { type: 'message_stop' },
  ]
  expect(readMessages(events.map((event) => JSON.stringify(event)))).toMatchObject({
    inputTokens: 10,
    outputTokens: 4,
    searchCount: 2,
    answer: 'Answer',
  })
})

it.each(models.slice(2, 4))(
  'finishes $provider searches at message_stop without waiting for EOF',
  async (model) => {
    const route = searchRoute(model)
    if (!route) throw new Error('Missing native route')
    const controller = new AbortController()
    const cancel = vi.fn()
    const stream = new ReadableStream(
      {
        start(output) {
          for (const event of messages) {
            output.enqueue(
              new TextEncoder().encode(
                `event: ${event.type}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`,
              ),
            )
          }
        },
        pull() {
          controller.abort()
        },
        cancel,
      },
      { highWaterMark: 0 },
    )
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(stream, { headers: { 'content-type': 'Text/Event-Stream; charset=utf-8' } }),
    )
    const result = await nativeSearch(
      route,
      model,
      'q',
      'fixture',
      controller.signal,
      async () => {},
    )
    expect(result.result).toEqual(readMessages(messages.map((event) => JSON.stringify(event))))
    expect(cancel).toHaveBeenCalledOnce()
    expect(stream.locked).toBe(false)
  },
)

it('requires the complete event-stream media type before reading a search result', async () => {
  const model = models[0]
  if (!model) throw new Error('Missing fixture')
  const route = searchRoute(model)
  if (!route) throw new Error('Missing fixture')
  const reply = stream([response])
  reply.headers.set('content-type', 'text/event-streaming')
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
  expect(diagnostics).toMatchObject({ stage: 'content_type', contentType: 'other' })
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
    expect(body).not.toMatch(/history|memory/)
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
        input: [
          {
            role: 'user',
            content:
              route.provider === 'openai' ? [{ type: 'input_text', text: 'question' }] : 'question',
          },
        ],
        stream: true,
        store: false,
        tools:
          route.provider === 'xai'
            ? [{ type: 'web_search' }, { type: 'x_search' }]
            : [{ type: 'web_search' }],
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
    if (model.provider === 'openai' || model.provider === 'xai')
      requireSearchCredential(route, 'oauth_subscription')
    else
      expect(() => requireSearchCredential(route, 'oauth_subscription')).toThrow(
        'unsupported_credential_kind',
      )
    expect(searchRoute(model, 'keyless')).toBeUndefined()
    expect(searchRoute({ ...model, baseUrl: 'https://proxy.example.org' })).toBeUndefined()
  },
)

it('keeps an answer from data that has no page, such as the weather', () => {
  const output = [
    {
      type: 'web_search_call',
      id: 'ws_1',
      status: 'completed',
      action: {
        type: 'search',
        query: 'weather: Tokyo, Japan',
        sources: [
          { type: 'api', name: 'oai-weather' },
          { type: 'url', url: 'https://example.org/forecast' },
        ],
      },
    },
    {
      type: 'message',
      status: 'completed',
      content: [{ type: 'output_text', text: 'Cloudy, 2 to 6 degrees', annotations: [] }],
    },
  ]
  const result = readResponses([
    JSON.stringify({ type: 'response.completed', response: { status: 'completed', output } }),
  ])
  expect(result.answer).toBe('Cloudy, 2 to 6 degrees')
  expect(result.sources.map((source) => source.url)).toEqual(['https://example.org/forecast'])
})

it('counts posts searched on X as evidence and names cited posts by their URL', () => {
  const search = (status: string) => ({
    type: 'custom_tool_call',
    call_id: 'xs_1',
    name: 'x_keyword_search',
    input: '{"query":"question"}',
    status,
  })
  const post = 'https://x.com/i/status/1'
  const message = {
    type: 'message',
    content: [
      {
        type: 'output_text',
        text: 'Answer',
        annotations: [{ type: 'url_citation', url: post, title: '1' }],
      },
    ],
  }
  const events = (output: unknown[]) => [
    JSON.stringify({ type: 'response.completed', response: { status: 'completed', output } }),
  ]
  expect(readResponses(events([search('completed'), message]))).toMatchObject({
    answer: 'Answer',
    searchCount: 1,
    sources: [{ url: post, title: post }],
  })
  expect(() => readResponses(events([search('failed'), message]))).toThrow('search_not_performed')
  expect(() =>
    readResponses(events([{ ...search('completed'), call_id: 'as_1' }, message])),
  ).toThrow('search_not_performed')
})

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

it.each(['response.completed', 'response.done'])(
  'finishes a headerless OpenAI search at %s without waiting for EOF',
  async (type) => {
    const model = models[0]
    if (!model) throw new Error('Missing fixture')
    const route = searchRoute(model)
    if (!route) throw new Error('Missing fixture')
    const cancel = vi.fn()
    const data = new TextEncoder().encode(
      `: 検索中\r\n\r\n${doneItems.map((event) => `event: ${event.type}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join('')}data: ${JSON.stringify({ ...receipt, type })}\n\n`,
    )
    const reply = new Response(
      new ReadableStream({
        start(controller) {
          for (const byte of data) controller.enqueue(Uint8Array.of(byte))
        },
        cancel,
      }),
    )
    vi.stubGlobal('fetch', async () => reply)
    const diagnostics = {}
    const result = await nativeSearch(
      route,
      model,
      'q',
      'fixture',
      AbortSignal.timeout(1000),
      async () => {},
      diagnostics,
    )
    expect(result.result).toEqual(readResponses([JSON.stringify(response)]))
    expect(diagnostics).toMatchObject({ stage: 'complete', events: 3, receivedBytes: data.length })
    expect(cancel).toHaveBeenCalledOnce()
  },
)

it('rejects an oversized Responses stream before accepting its terminal event', async () => {
  const model = models[0]
  if (!model) throw new Error('Missing fixture')
  const route = searchRoute(model)
  if (!route) throw new Error('Missing fixture')
  const reply = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(':' + 'x'.repeat(512 * 1024 - 3) + '\n\n'))
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(response)}\n\n`))
        controller.close()
      },
    }),
  )
  vi.stubGlobal('fetch', async () => reply)
  await expect(
    nativeSearch(route, model, 'q', 'fixture', new AbortController().signal, async () => {}),
  ).rejects.toThrow('response_too_large')
})

it('does not mistake a completed item for a terminal response or accept a partial frame on abort', async () => {
  const model = models[0]
  if (!model) throw new Error('Missing fixture')
  const route = searchRoute(model)
  if (!route) throw new Error('Missing fixture')
  const controller = new AbortController()
  const cancel = vi.fn()
  const reply = new Response(
    new ReadableStream({
      start(stream) {
        stream.enqueue(
          new TextEncoder().encode(
            `data: ${JSON.stringify(doneItems[0])}\n\ndata: ${JSON.stringify(receipt)}\n`,
          ),
        )
      },
      pull() {
        controller.abort()
      },
      cancel,
    }),
  )
  vi.stubGlobal('fetch', async () => reply)
  await expect(
    nativeSearch(route, model, 'q', 'fixture', controller.signal, async () => {}),
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(cancel).toHaveBeenCalledOnce()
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

it('uses a saved search model only when it still matches the native route', () => {
  const agent = models[0]
  if (!agent) throw new Error('missing search fixture')
  const saved = { ...agent, id: 'saved-model' }
  const otherApi = { ...agent, id: 'other-api', api: 'other-api' }
  const lookup = (provider: string, id: string) =>
    provider === agent.provider && id === saved.id
      ? saved
      : provider === agent.provider && id === otherApi.id
        ? otherApi
        : undefined
  expect(chooseSearchModel(agent, saved.id, lookup).id).toBe(saved.id)
  expect(chooseSearchModel(agent, undefined, lookup).id).toBe(agent.id)
  expect(chooseSearchModel(agent, 'missing', lookup).id).toBe(agent.id)
  expect(chooseSearchModel(agent, otherApi.id, lookup).id).toBe(agent.id)
  expect(chooseSearchModel(agent, saved.id, lookup, 'keyless').id).toBe(agent.id)
  expect(nativeSearchProviders()).toEqual(models.map((model) => model.provider))
})

const catalog = builtinModels({
  authContext: { env: async () => undefined, fileExists: async () => false },
})

function catalogModel(provider: string, id: string) {
  const model = catalog.getModel(provider, id)
  if (!model) throw new Error(`Pi catalog has no ${provider}/${id}`)
  return model
}

it('lowers OpenAI and xAI search effort only when the catalog offers low', () => {
  const reasoning = catalogModel('openai', 'gpt-5.1')
  const plain = catalogModel('openai', 'gpt-4.1')
  const mini = catalogModel('openai', 'gpt-4o-mini')
  const pro = catalogModel('openai', 'gpt-5.2-pro')
  const unmapped = catalogModel('openai', 'chat-latest')
  const grok = catalogModel('xai', 'grok-4.5')
  expect(reasoning.thinkingLevelMap?.low).not.toBeNull()
  expect(pro.thinkingLevelMap?.low).toBeNull()
  expect(unmapped.thinkingLevelMap).toBeUndefined()
  expect(plain.reasoning).toBe(false)
  expect(responsesRequest('openai', reasoning, 'q').reasoning).toEqual({ effort: 'low' })
  expect(responsesRequest('openai', plain, 'q')).not.toHaveProperty('reasoning')
  expect(responsesRequest('openai', mini, 'q')).not.toHaveProperty('reasoning')
  expect(responsesRequest('openai', pro, 'q')).not.toHaveProperty('reasoning')
  expect(responsesRequest('openai', unmapped, 'q')).not.toHaveProperty('reasoning')
  expect(responsesRequest('xai', grok, 'q').reasoning).toEqual({ effort: 'low' })
  for (const provider of ['openai', 'xai'] as const) {
    for (const model of catalog.getModels(provider)) {
      const effort = responsesRequest(provider, model, 'q').reasoning?.effort
      expect(effort === undefined || effort === 'low').toBe(true)
    }
  }
})

it('disables Anthropic and DeepSeek thinking, or lowers effort when thinking cannot be disabled', () => {
  const opus = catalogModel('anthropic', 'claude-opus-5')
  const older = catalogModel('anthropic', 'claude-haiku-4-5')
  const opus55 = catalogModel('anthropic', 'claude-opus-5-5')
  const fable = catalogModel('anthropic', 'claude-fable-5')
  const deepseek = catalogModel('deepseek', 'deepseek-flash')
  const deepseekPro = catalogModel('deepseek', 'deepseek-v4-pro')
  expect(opus.thinkingLevelMap?.off).not.toBeNull()
  expect(older.thinkingLevelMap).toBeUndefined()
  expect(opus55.thinkingLevelMap?.off).toBeNull()
  expect(fable.thinkingLevelMap?.off).toBeNull()
  expect(messagesThinking(opus)).toEqual({ thinking: { type: 'disabled' } })
  expect(messagesThinking(older)).toEqual({ thinking: { type: 'disabled' } })
  expect(messagesThinking(opus55)).toEqual({ output_config: { effort: 'low' } })
  expect(messagesThinking(fable)).toEqual({ output_config: { effort: 'low' } })
  expect(messagesThinking(deepseek)).toEqual({ thinking: { type: 'disabled' } })
  expect(messagesThinking(deepseekPro)).toEqual({ thinking: { type: 'disabled' } })
  expect(messagesRequest('anthropic', opus, 'q')).toMatchObject({ thinking: { type: 'disabled' } })
  expect(JSON.stringify(messagesRequest('anthropic', opus, 'q'))).not.toContain('output_config')
  expect(messagesRequest('anthropic', opus55, 'q')).toMatchObject({
    output_config: { effort: 'low' },
  })
  expect(JSON.stringify(messagesRequest('anthropic', opus55, 'q'))).not.toContain('"thinking"')
  expect(messagesRequest('deepseek', deepseek, 'q')).toMatchObject({
    thinking: { type: 'disabled' },
  })
  expect(messagesRequest('deepseek', deepseek, 'q').tools).toEqual([
    { type: 'web_search_20260209', name: 'web_search', max_uses: 3 },
  ])
})

it('sets one Google thinking control from the catalog, and omits it when the model does not reason', () => {
  const flash3 = catalogModel('google', 'gemini-3-flash-preview')
  const pro3 = catalogModel('google', 'gemini-3.1-pro-preview')
  const gemini4 = catalogModel('google', 'gemini-4-argon')
  const flash = catalogModel('google', 'gemini-2.5-flash')
  const lite = catalogModel('google', 'gemini-2.5-flash-lite')
  const pro = catalogModel('google', 'gemini-2.5-pro')
  expect(flash3.thinkingLevelMap?.minimal).not.toBeNull()
  expect(pro3.thinkingLevelMap?.minimal).toBeNull()
  expect(gemini4.thinkingLevelMap?.minimal).toBeNull()
  expect(googleRequest('q', flash3).generationConfig).toEqual({
    thinkingConfig: { thinkingLevel: 'MINIMAL' },
  })
  expect(googleRequest('q', pro3).generationConfig).toEqual({
    thinkingConfig: { thinkingLevel: 'LOW' },
  })
  expect(googleRequest('q', gemini4).generationConfig).toEqual({
    thinkingConfig: { thinkingLevel: 'LOW' },
  })
  expect(googleRequest('q', flash).generationConfig).toEqual({
    thinkingConfig: { thinkingBudget: 0 },
  })
  expect(googleRequest('q', lite).generationConfig).toEqual({
    thinkingConfig: { thinkingBudget: 0 },
  })
  expect(googleRequest('q', pro).generationConfig).toEqual({
    thinkingConfig: { thinkingBudget: 128 },
  })
  for (const model of [flash3, pro3, gemini4, flash, lite, pro]) {
    const config = googleRequest('q', model).generationConfig?.thinkingConfig
    expect(config && 'thinkingLevel' in config && 'thinkingBudget' in config).toBe(false)
  }
  expect(googleRequest('q', { id: 'plain', reasoning: false })).not.toHaveProperty(
    'generationConfig',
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
