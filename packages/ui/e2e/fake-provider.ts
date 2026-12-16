/**
 * Local fake OpenAI-compatible provider for browser e2e (no network, no API key): implements the
 * Responses SSE endpoint the agents use, echoing the last user text it received so the test can
 * prove exactly which input a turn carried. A `__control` surface scripts latency and 401
 * failures; `__state` exposes every received request (monotonic ids, never reset) and whether
 * the client aborted it. Started by `serve-stack.ts` unless a real API key is configured.
 *
 * @module
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

const port = Number(process.env.FAKE_PROVIDER_PORT ?? 4010)

interface CallRecord {
  id: number
  lastUserText: string
  /** 'started' | 'completed' | 'failed401' | 'aborted' */
  status: string
  aborted: boolean
}

interface ProviderState {
  delayMs: number
  failNext401: number
  nextId: number
  calls: CallRecord[]
}

const state: ProviderState = { delayMs: 0, failNext401: 0, nextId: 1, calls: [] }

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

/** Every user message text in a Responses (or Chat Completions) request body, in order. */
function userTextsOf(body: unknown): string[] {
  if (typeof body !== 'object' || body === null) return []
  const items =
    'input' in body && Array.isArray(body.input)
      ? body.input
      : 'messages' in body && Array.isArray(body.messages)
        ? body.messages
        : []
  const texts: string[] = []
  for (const item of items) {
    if (typeof item !== 'object' || item === null || !('role' in item) || item.role !== 'user') {
      continue
    }
    const content = 'content' in item ? item.content : undefined
    if (typeof content === 'string') texts.push(content)
    else if (Array.isArray(content)) {
      texts.push(
        content
          .map((part: unknown) =>
            typeof part === 'object' &&
            part !== null &&
            'text' in part &&
            typeof part.text === 'string'
              ? part.text
              : '',
          )
          .join(''),
      )
    }
  }
  return texts
}

function waitDelay(req: IncomingMessage, res: ServerResponse): Promise<void> {
  return new Promise((resolve) => {
    if (state.delayMs <= 0) {
      resolve()
      return
    }
    const timer = setTimeout(resolve, state.delayMs)
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    res.on('close', done)
    req.on('close', done)
  })
}

function sse(res: ServerResponse, text: string, call: number): void {
  const item = {
    type: 'message',
    id: `msg_fake_${call}`,
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  }
  const events: Array<[string, unknown]> = [
    [
      'response.created',
      { type: 'response.created', response: { id: `resp_fake_${call}`, status: 'in_progress' } },
    ],
    [
      'response.output_item.added',
      { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
    ],
    [
      'response.output_text.delta',
      {
        type: 'response.output_text.delta',
        output_index: 0,
        content_index: 0,
        item_id: item.id,
        delta: text,
      },
    ],
    ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item }],
    [
      'response.completed',
      {
        type: 'response.completed',
        response: {
          id: `resp_fake_${call}`,
          status: 'completed',
          output: [item],
          usage: { input_tokens: 5, output_tokens: 4, total_tokens: 9 },
        },
      },
    ],
  ]
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  for (const [event, data] of events)
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  res.end()
}

const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (req.method === 'POST' && url.pathname === '/__control') {
    let body = ''
    for await (const chunk of req) body += chunk
    const control: unknown = JSON.parse(body || '{}')
    if (typeof control !== 'object' || control === null) {
      sendJson(res, 400, { error: 'control must be an object' })
      return
    }
    if ('reset' in control && control.reset === true) {
      state.delayMs = 0
      state.failNext401 = 0
    }
    if ('delayMs' in control && typeof control.delayMs === 'number') {
      state.delayMs = control.delayMs
    }
    if ('failNext401' in control && typeof control.failNext401 === 'number') {
      state.failNext401 = control.failNext401
    }
    sendJson(res, 200, {
      delayMs: state.delayMs,
      failNext401: state.failNext401,
      calls: state.calls.length,
    })
    return
  }
  if (req.method === 'GET' && url.pathname === '/__state') {
    sendJson(res, 200, {
      delayMs: state.delayMs,
      failNext401: state.failNext401,
      calls: state.calls,
    })
    return
  }
  if (req.method === 'POST' && url.pathname === '/v1/responses') {
    let raw = ''
    for await (const chunk of req) raw += chunk
    let parsed: unknown
    try {
      parsed = JSON.parse(raw || '{}')
    } catch {
      parsed = null
    }
    const userTexts = userTextsOf(parsed)
    const record: CallRecord = {
      id: state.nextId,
      lastUserText: userTexts.at(-1) ?? '',
      status: 'started',
      aborted: false,
    }
    state.nextId += 1
    state.calls.push(record)
    let finished = false
    res.on('close', () => {
      if (!finished) {
        record.aborted = true
        record.status = 'aborted'
      }
    })
    const fail = state.failNext401 > 0
    if (fail) state.failNext401 -= 1
    await waitDelay(req, res)
    if (res.destroyed || record.aborted) return
    finished = true
    if (fail) {
      record.status = 'failed401'
      sendJson(res, 401, {
        error: {
          message: 'Incorrect API key provided: sk-fake-e2e. (fake provider)',
          type: 'invalid_request_error',
          code: 'invalid_api_key',
        },
      })
      return
    }
    record.status = 'completed'
    sse(res, `fake-answer[${record.lastUserText.slice(0, 4_000)}]#${record.id}`, record.id)
    return
  }
  sendJson(res, 404, { error: { message: 'not found (fake provider)' } })
})

server.listen(port, '127.0.0.1', () => {
  console.log(`fake-provider listening on ${port}`)
})
