import {
  Client,
  type CallToolRequestParams,
  StreamableHTTPClientTransport,
  ProtocolError,
  isJSONRPCRequest,
} from '@modelcontextprotocol/client'
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/client/validators/cf-worker'
import * as v from 'valibot'
import { MCP_TOOL_LIMIT } from '../../../protocol.ts'
import { normalizeUrl } from '../../../shared/http/url.ts'

export const MCP_PROTOCOL = '2025-11-25'
const MODERN_PROTOCOL = '2026-07-28'
const clientInfo = { name: 'kodama', version: '1' }
export const MCP_MAX_BYTES = 1_048_576

export function mcpEndpoint(input: string): string {
  const url = new URL(normalizeUrl(input))
  if (url.protocol !== 'https:' || url.search || new URL(input).hash)
    throw new TypeError('mcp_endpoint_invalid')
  return url.href
}

function initializeRejected(status: number) {
  return status === 400 || status === 404 || status === 405
}

export async function probeMcpAuthorization(endpoint: string, signal: AbortSignal) {
  const probe = (modern: boolean) =>
    fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': modern ? MODERN_PROTOCOL : MCP_PROTOCOL,
        ...(modern ? { 'Mcp-Method': 'server/discover' } : {}),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: modern ? 'server/discover' : 'initialize',
        params: modern
          ? {
              _meta: {
                'io.modelcontextprotocol/protocolVersion': MODERN_PROTOCOL,
                'io.modelcontextprotocol/clientInfo': clientInfo,
                'io.modelcontextprotocol/clientCapabilities': {},
              },
            }
          : { protocolVersion: MCP_PROTOCOL, capabilities: {}, clientInfo },
      }),
    })
  const response = await probe(false)
  if (!initializeRejected(response.status) || response.headers.has('WWW-Authenticate'))
    return response
  await response.body?.cancel().catch(() => undefined)
  return probe(true)
}

interface Binding {
  endpoint: string
  sessionId?: string
  protocol?: string
}

export type McpAuthorizationPurpose = 'request' | 'cleanup'
export type McpAuthorization = (
  signal: AbortSignal,
  purpose: McpAuthorizationPurpose,
) => Promise<
  | {
      access: string | null
      expiresAt: number | null
      revision: number
      onAuthenticationFailure?: (failure: string, revision: number) => Promise<void>
    }
  | undefined
>

function setMcpBearer(headers: Headers, token: Awaited<ReturnType<McpAuthorization>>) {
  if (token === undefined) return
  if (token.expiresAt !== null && token.expiresAt <= Date.now()) throw new Error('mcp_unavailable')
  if (token.access !== null) headers.set('Authorization', `Bearer ${token.access}`)
}

export function validMcpSessionId(value: string | null): value is string {
  return value !== null && /^[\x21-\x7e]{1,256}$/u.test(value)
}

interface Exchange {
  signal: AbortSignal
  authorize: McpAuthorization
  beforeDispatch?: () => void
  sent: boolean
  requestId?: number | string
  bytes: number
  cancel?: () => Promise<void>
  failure?: Error
}

function boundedResponse(response: Response, exchange: Exchange) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('mcp_result_invalid')
  const cancel = () => reader.cancel().catch(() => undefined)
  exchange.cancel = cancel
  const events =
    response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ===
    'text/event-stream'
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })
  const encoder = new TextEncoder()
  let afterCr = false
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await reader.read()
      if (chunk.done) {
        decoder.decode()
        return controller.close()
      }
      exchange.bytes += chunk.value.byteLength
      if (exchange.bytes > MCP_MAX_BYTES) {
        await cancel()
        throw new Error('mcp_result_invalid')
      }
      let text = decoder.decode(chunk.value, { stream: true })
      if (!text) return controller.enqueue(new Uint8Array())
      // SSE treats a trailing CR as a line break even when the stream stays open.
      if (events) {
        if (afterCr && text.startsWith('\n')) text = text.slice(1)
        afterCr = text.endsWith('\r')
        text = text.replace(/\r\n?/gu, '\n')
      }
      controller.enqueue(encoder.encode(text))
    },
    cancel,
  })
  return new Response(body, { headers: response.headers, status: response.status })
}

async function sendBound(
  binding: Binding,
  exchange: Exchange,
  init: RequestInit,
  initializing: boolean,
) {
  const { signal, authorize } = exchange
  const body = init.body
  if (typeof body !== 'string') throw new Error('mcp_request_invalid')
  if (body.length > MCP_MAX_BYTES || new TextEncoder().encode(body).length > MCP_MAX_BYTES)
    throw new Error('mcp_request_limit')
  const headers = new Headers(init.headers)
  const notification = initializing && exchange.sent
  const outgoing: unknown = JSON.parse(body)
  if (notification) {
    if (!v.is(v.object({ method: v.literal('notifications/initialized') }), outgoing))
      throw new Error('mcp_server_request_unsupported')
    binding.protocol = headers.get('MCP-Protocol-Version') ?? MCP_PROTOCOL
  } else {
    if (!v.is(v.object({ id: v.union([v.number(), v.string()]) }), outgoing))
      throw new Error('mcp_request_invalid')
    exchange.requestId = outgoing.id
  }
  exchange.sent = true
  if (!headers.has('MCP-Protocol-Version')) headers.set('MCP-Protocol-Version', MCP_PROTOCOL)
  signal.throwIfAborted()
  const token = await authorize(signal, 'request')
  signal.throwIfAborted()
  setMcpBearer(headers, token)
  exchange.beforeDispatch?.()
  const response = await fetch(binding.endpoint, {
    method: 'POST',
    headers,
    redirect: 'error',
    signal,
    body,
  }).catch(() => {
    throw new Error(signal.aborted ? 'mcp_interrupted' : 'mcp_outcome_unknown')
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    if (response.status === 401 || response.status === 403) {
      const failure = response.status === 401 ? 'mcp_auth_required' : 'mcp_scope_required'
      await token?.onAuthenticationFailure?.(failure, token.revision)
      throw new Error(failure)
    }
    if (initializing && !notification && initializeRejected(response.status))
      throw new Error('mcp_initialize_rejected')
    if (response.status === 404 && binding.sessionId) {
      delete binding.sessionId
      throw new Error('mcp_session_expired')
    }
    throw new Error('mcp_unavailable')
  }
  const received = response.headers.get('MCP-Session-Id')
  if (received !== null && headers.get('MCP-Protocol-Version') !== MODERN_PROTOCOL) {
    if (
      !validMcpSessionId(received) ||
      ((!initializing || notification) && binding.sessionId !== received)
    ) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error('mcp_result_invalid')
    }
    binding.sessionId = received
  }
  if (notification || response.status === 202) {
    await response.body?.cancel().catch(() => undefined)
    if (!notification || (response.status !== 202 && response.status !== 204))
      throw new Error('mcp_result_invalid')
    return new Response(null, { status: 204 })
  }
  return boundedResponse(response, exchange)
}

function createSession(endpoint: string, modern: boolean) {
  const binding: Binding = { endpoint }
  const client = new Client(clientInfo, {
    versionNegotiation: { mode: modern ? { pin: MODERN_PROTOCOL } : 'legacy' },
    supportedProtocolVersions: modern
      ? [MODERN_PROTOCOL]
      : [MCP_PROTOCOL, '2025-06-18', '2025-03-26'],
    jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
    inputRequired: { autoFulfill: false },
  })
  let active: Exchange | undefined
  let stale = false
  const failed = new AbortController()
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    reconnectionOptions: {
      maxRetries: 0,
      initialReconnectionDelay: 0,
      maxReconnectionDelay: 0,
      reconnectionDelayGrowFactor: 1,
    },
    fetch: async (url, init) => {
      const exchange = active
      if (
        !exchange ||
        String(url) !== endpoint ||
        init?.method !== 'POST' ||
        (exchange.sent && binding.protocol) ||
        exchange.signal.aborted
      )
        throw new Error('mcp_request_invalid')
      try {
        return await sendBound(binding, exchange, init, !binding.protocol)
      } catch (error) {
        exchange.failure ??= error instanceof Error ? error : new Error('mcp_unavailable')
        throw exchange.failure
      }
    },
  })
  transport.onmessage = (message) => {
    if (isJSONRPCRequest(message)) failed.abort(new Error('mcp_server_request_unsupported'))
    else if ('id' in message && message.id !== active?.requestId)
      failed.abort(new Error('mcp_result_invalid'))
  }
  client.onerror = () => failed.abort(new Error('mcp_result_invalid'))
  client.setNotificationHandler('notifications/tools/list_changed', () => {
    stale = true
  })
  async function run<T>(
    authorize: McpAuthorization,
    parent: AbortSignal,
    operation: (signal: AbortSignal) => Promise<T>,
    invalid: string,
    beforeDispatch?: () => void,
  ) {
    if (active) throw new Error('mcp_concurrency_limit')
    const signal = AbortSignal.any([parent, failed.signal])
    const exchange: Exchange = { signal, authorize, beforeDispatch, bytes: 0, sent: false }
    active = exchange
    try {
      const result = await operation(signal)
      signal.throwIfAborted()
      return { result, bytes: exchange.bytes }
    } catch (error) {
      if (exchange.failure) throw exchange.failure
      if (parent.aborted) throw new Error('mcp_interrupted')
      if (error instanceof ProtocolError) throw new Error('mcp_remote_error')
      if (
        failed.signal.reason instanceof Error &&
        failed.signal.reason.message === 'mcp_server_request_unsupported'
      )
        throw failed.signal.reason
      throw new Error(invalid)
    } finally {
      active = undefined
      await exchange.cancel?.()
    }
  }
  return {
    binding,
    client,
    transport,
    run,
    get stale() {
      return stale
    },
    get serverIcons() {
      return client.getServerVersion()?.icons
    },
  }
}

type McpSession = ReturnType<typeof createSession>

export async function openMcpSession(
  endpoint: string,
  authorize: McpAuthorization,
  signal: AbortSignal,
): Promise<McpSession> {
  const initialization = AbortSignal.any([signal, AbortSignal.timeout(5_000)])
  async function connect(modern: boolean): Promise<McpSession> {
    const session = createSession(mcpEndpoint(endpoint), modern)
    const { client, transport, binding } = session
    try {
      await session.run(
        authorize,
        initialization,
        (signal) => client.connect(transport, { signal, timeout: 5000 }),
        'mcp_protocol_unsupported',
      )
      const protocol = client.getNegotiatedProtocolVersion()
      if (!protocol || !client.getServerCapabilities()?.tools)
        throw new Error('mcp_protocol_unsupported')
      binding.protocol = protocol
      return session
    } catch (error) {
      await closeMcpSession(session, authorize)
      if (
        !modern &&
        !binding.sessionId &&
        error instanceof Error &&
        ['mcp_initialize_rejected', 'mcp_remote_error'].includes(error.message)
      )
        return connect(true)
      throw error
    }
  }
  return connect(false)
}

// GitHub publishes array output schemas and structured results beyond the SDK's object-only tool types.
const pageSchema = v.object({ tools: v.array(v.unknown()), nextCursor: v.optional(v.string()) })
export async function listMcpTools(
  session: McpSession,
  authorize: McpAuthorization,
  signal: AbortSignal,
): Promise<unknown[]> {
  const tools: unknown[] = []
  const cursors = new Set<string>()
  let cursor: string | undefined
  let total = 0
  for (let page = 0; page < 32; page++) {
    const { result, bytes } = await session.run(
      authorize,
      signal,
      (signal) =>
        session.client.request(
          { method: 'tools/list', params: cursor ? { cursor } : {} },
          pageSchema,
          { signal },
        ),
      'mcp_catalog_invalid',
    )
    total += bytes
    if (tools.length + result.tools.length > MCP_TOOL_LIMIT || total > MCP_MAX_BYTES)
      throw new Error('mcp_catalog_limit')
    tools.push(...result.tools)
    cursor = result.nextCursor
    if (cursor === undefined) return tools
    if (!cursor || cursors.has(cursor)) throw new Error('mcp_catalog_invalid')
    cursors.add(cursor)
  }
  throw new Error('mcp_catalog_limit')
}

export async function callMcpTool(
  session: McpSession,
  params: CallToolRequestParams,
  authorize: McpAuthorization,
  signal: AbortSignal,
  beforeDispatch?: () => void,
) {
  const { result } = await session.run(
    authorize,
    signal,
    (signal) =>
      session.client.request({ method: 'tools/call', params }, v.looseObject({}), { signal }),
    'mcp_result_invalid',
    beforeDispatch,
  )
  return result
}

export async function closeMcpSession(
  session: McpSession | Binding,
  authorize: McpAuthorization,
  parentSignal?: AbortSignal,
): Promise<void> {
  const binding = 'binding' in session ? session.binding : session
  if ('client' in session) await session.client.close().catch(() => undefined)
  if (!binding.sessionId) return
  try {
    const timeout = AbortSignal.timeout(1_000)
    const signal = parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout
    const token = await authorize(signal, 'cleanup')
    signal.throwIfAborted()
    const headers = new Headers({
      'MCP-Session-Id': binding.sessionId,
      'MCP-Protocol-Version': binding.protocol ?? MCP_PROTOCOL,
    })
    setMcpBearer(headers, token)
    const response = await fetch(binding.endpoint, {
      method: 'DELETE',
      headers,
      signal,
      redirect: 'error',
    })
    await response.body?.cancel().catch(() => undefined)
  } catch {}
}
