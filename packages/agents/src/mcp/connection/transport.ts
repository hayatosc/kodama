import { MCP_TOOL_LIMIT } from '../../protocol.ts'
import { normalizeUrl } from '../../tools/web/url.ts'
import { isRecord } from '../../lib/record.ts'
import { decodeUtf8, parseJson, readBody, record, sseData } from '../../tools/web/stream.ts'

export const MCP_PROTOCOL = '2025-11-25'
export const MCP_INITIALIZE_PARAMS = {
  protocolVersion: MCP_PROTOCOL,
  capabilities: {},
  clientInfo: { name: 'kodama', version: '1' },
} as const

export const MCP_REQUEST_HEADERS = {
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
  'MCP-Protocol-Version': MCP_PROTOCOL,
} as const

export const MCP_MAX_BYTES = 1_048_576

export function mcpEndpoint(input: string): string {
  const url = new URL(normalizeUrl(input))
  if (url.protocol !== 'https:' || url.search || new URL(input).hash)
    throw new TypeError('mcp_endpoint_invalid')
  return url.href
}

const MODERN_PROTOCOL = '2026-07-28'
const legacyVersions = new Set([MCP_PROTOCOL, '2025-06-18', '2025-03-26'])
const modernMetadata = {
  'io.modelcontextprotocol/protocolVersion': MODERN_PROTOCOL,
  'io.modelcontextprotocol/clientInfo': MCP_INITIALIZE_PARAMS.clientInfo,
  'io.modelcontextprotocol/clientCapabilities': MCP_INITIALIZE_PARAMS.capabilities,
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
      headers: modern
        ? {
            ...MCP_REQUEST_HEADERS,
            'MCP-Protocol-Version': MODERN_PROTOCOL,
            'Mcp-Method': 'server/discover',
          }
        : MCP_REQUEST_HEADERS,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: modern ? 'server/discover' : 'initialize',
        params: modern ? { _meta: modernMetadata } : MCP_INITIALIZE_PARAMS,
      }),
    })
  const response = await probe(false)
  if (!initializeRejected(response.status) || response.headers.has('WWW-Authenticate'))
    return response
  await response.body?.cancel().catch(() => undefined)
  return probe(true)
}

interface McpSession {
  endpoint: string
  protocol?: string
  sessionId?: string
  serverIcons?: readonly unknown[]
  nextId: number
  stale: boolean
  bytes: number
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

export async function openMcpSession(
  endpoint: string,
  authorize: McpAuthorization,
  signal: AbortSignal,
): Promise<McpSession> {
  const session: McpSession = { endpoint: mcpEndpoint(endpoint), nextId: 1, stale: false, bytes: 0 }
  const initialization = AbortSignal.any([signal, AbortSignal.timeout(5_000)])
  try {
    let result: unknown
    try {
      result = await mcpRequest(
        session,
        'initialize',
        MCP_INITIALIZE_PARAMS,
        authorize,
        initialization,
      )
    } catch (error) {
      // Only negotiation may try another protocol. Never replay a tool request.
      if (
        session.sessionId ||
        !(error instanceof Error) ||
        !['mcp_initialize_rejected', 'mcp_remote_error'].includes(error.message)
      )
        throw error
      session.protocol = MODERN_PROTOCOL
      const discovery = await mcpRequest(session, 'server/discover', {}, authorize, initialization)
      if (
        !isRecord(discovery) ||
        !Array.isArray(discovery.supportedVersions) ||
        !discovery.supportedVersions.includes(MODERN_PROTOCOL) ||
        !isRecord(discovery.capabilities) ||
        !discovery.capabilities.tools
      )
        throw new Error('mcp_protocol_unsupported')
      const info =
        isRecord(discovery._meta) && discovery._meta['io.modelcontextprotocol/serverInfo']
      if (isRecord(info) && Array.isArray(info.icons)) session.serverIcons = info.icons
      return session
    }
    if (
      !isRecord(result) ||
      typeof result.protocolVersion !== 'string' ||
      !legacyVersions.has(result.protocolVersion) ||
      !isRecord(result.capabilities) ||
      !result.capabilities.tools
    )
      throw new Error('mcp_protocol_unsupported')
    session.protocol = result.protocolVersion
    if (isRecord(result.serverInfo) && Array.isArray(result.serverInfo.icons)) {
      session.serverIcons = result.serverInfo.icons
    }
    // Server instructions are deliberately not adopted as instructions or permissions.
    await mcpRequest(
      session,
      'notifications/initialized',
      undefined,
      authorize,
      initialization,
      true,
    )
    return session
  } catch (error) {
    await closeMcpSession(session, authorize)
    throw error
  }
}

export async function mcpRequest(
  session: McpSession,
  method: string,
  params: unknown,
  authorize: McpAuthorization,
  signal: AbortSignal,
  notification = false,
): Promise<unknown> {
  signal.throwIfAborted()
  const id = notification ? undefined : session.nextId++
  let body: string
  try {
    const payload =
      session.protocol === MODERN_PROTOCOL
        ? {
            ...(isRecord(params) ? params : {}),
            _meta: modernMetadata,
          }
        : params
    body = JSON.stringify({ jsonrpc: '2.0', id, method, params: payload })
  } catch {
    throw new Error('mcp_request_invalid')
  }
  if (body.length > MCP_MAX_BYTES || new TextEncoder().encode(body).byteLength > MCP_MAX_BYTES)
    throw new Error('mcp_request_limit')
  const token = await authorize(signal, 'request')
  signal.throwIfAborted()
  const headers = new Headers(MCP_REQUEST_HEADERS)
  if (session.protocol) headers.set('MCP-Protocol-Version', session.protocol)
  if (session.protocol === MODERN_PROTOCOL) {
    headers.set('Mcp-Method', method)
    if (method === 'tools/call' && isRecord(params) && typeof params.name === 'string') {
      const name = params.name
      headers.set(
        'Mcp-Name',
        /^[\x21-\x7e]+$/u.test(name) && !name.startsWith('=?base64?')
          ? name
          : `=?base64?${btoa(String.fromCharCode(...new TextEncoder().encode(name)))}?=`,
      )
    }
  }
  if (session.sessionId !== undefined) headers.set('MCP-Session-Id', session.sessionId)
  setMcpBearer(headers, token)
  let response: Response
  try {
    response = await fetch(session.endpoint, {
      method: 'POST',
      headers,
      redirect: 'error',
      signal,
      body,
    })
  } catch {
    throw new Error(signal.aborted ? 'mcp_interrupted' : 'mcp_outcome_unknown')
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    if (response.status === 401 || response.status === 403) {
      const failure = response.status === 401 ? 'mcp_auth_required' : 'mcp_scope_required'
      await token?.onAuthenticationFailure?.(failure, token.revision)
      throw new Error(failure)
    }
    if (method === 'initialize' && initializeRejected(response.status))
      throw new Error('mcp_initialize_rejected')
    if (response.status === 404 && session.sessionId) {
      delete session.sessionId
      throw new Error('mcp_session_expired')
    }
    throw new Error('mcp_unavailable')
  }
  const receivedSession = response.headers.get('MCP-Session-Id')
  if (receivedSession !== null && session.protocol !== MODERN_PROTOCOL) {
    if (
      !validMcpSessionId(receivedSession) ||
      (session.sessionId !== undefined && session.sessionId !== receivedSession)
    ) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error('mcp_result_invalid')
    }
    session.sessionId = receivedSession
  }
  if (notification && (response.status === 202 || response.status === 204)) {
    await response.body?.cancel().catch(() => undefined)
    return undefined
  }
  try {
    const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
    if (type !== 'application/json' && type !== 'text/event-stream') {
      await response.body?.cancel().catch(() => undefined)
      throw new Error('mcp_result_invalid')
    }
    let matched = false
    let result: unknown
    const consume = (value: unknown): boolean => {
      const message = record(value)
      if (message.jsonrpc !== '2.0') throw new Error('mcp_result_invalid')
      if (message.method !== undefined) {
        if (message.id !== undefined) throw new Error('mcp_server_request_unsupported')
        if (message.method === 'notifications/tools/list_changed') session.stale = true
        return false
      }
      if (notification || message.id !== id || matched) throw new Error('mcp_result_invalid')
      matched = true
      if (message.error !== undefined) throw new Error('mcp_remote_error')
      if (!Object.hasOwn(message, 'result')) throw new Error('mcp_result_invalid')
      result = message.result
      return true
    }
    if (type === 'text/event-stream') {
      await readMcpEvents(response, signal, consume, (bytes) => {
        session.bytes += bytes
      })
    } else {
      const bytes = await readBody(response, MCP_MAX_BYTES, signal)
      session.bytes += bytes.byteLength
      consume(parseJson(decodeUtf8(bytes)))
    }
    if (!notification && !matched) throw new Error('mcp_result_invalid')
    return result
  } catch (error) {
    if (
      error instanceof Error &&
      ['mcp_remote_error', 'mcp_server_request_unsupported'].includes(error.message)
    )
      throw error
    throw new Error(signal.aborted ? 'mcp_interrupted' : 'mcp_result_invalid')
  }
}

async function readMcpEvents(
  response: Response,
  signal: AbortSignal,
  consume: (value: unknown) => boolean,
  observe: (bytes: number) => void,
): Promise<void> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('mcp_result_invalid')
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })
  let bytes = 0
  let pending = ''
  let event = ''
  let afterCr = false
  const abort = () => {
    void reader.cancel().catch(() => undefined)
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    while (true) {
      signal.throwIfAborted()
      const chunk = await reader.read()
      signal.throwIfAborted()
      if (chunk.done) {
        decoder.decode()
        throw new Error('mcp_result_invalid')
      }
      bytes += chunk.value.byteLength
      observe(chunk.value.byteLength)
      if (bytes > MCP_MAX_BYTES) throw new Error('mcp_result_invalid')
      pending += decoder.decode(chunk.value, { stream: true })
      while (true) {
        if (!pending) break
        if (afterCr && pending.startsWith('\n')) pending = pending.slice(1)
        afterCr = false
        const end = pending.search(/[\r\n]/u)
        if (end < 0) break
        const line = pending.slice(0, end)
        afterCr = pending[end] === '\r'
        pending = pending.slice(end + 1)
        if (line !== '') event += `${line}\n`
        else {
          for (const data of event === '' ? [] : sseData(`${event}\n`))
            if (data !== '' && consume(parseJson(data))) return
          event = ''
        }
      }
    }
  } finally {
    signal.removeEventListener('abort', abort)
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export async function listMcpTools(
  session: McpSession,
  authorize: McpAuthorization,
  signal: AbortSignal,
): Promise<unknown[]> {
  const tools: unknown[] = []
  const cursors = new Set<string>()
  let cursor: string | undefined
  const startBytes = session.bytes
  for (let page = 0; page < 32; page++) {
    const result = await mcpRequest(
      session,
      'tools/list',
      cursor ? { cursor } : {},
      authorize,
      signal,
    )
    if (!isRecord(result) || !Array.isArray(result.tools)) throw new Error('mcp_catalog_invalid')
    if (
      tools.length + result.tools.length > MCP_TOOL_LIMIT ||
      session.bytes - startBytes > MCP_MAX_BYTES
    )
      throw new Error('mcp_catalog_limit')
    tools.push(...result.tools)
    if (result.nextCursor === undefined) return tools
    if (
      typeof result.nextCursor !== 'string' ||
      !result.nextCursor ||
      cursors.has(result.nextCursor)
    )
      throw new Error('mcp_catalog_invalid')
    cursor = result.nextCursor
    cursors.add(cursor)
  }
  throw new Error('mcp_catalog_limit')
}

export async function closeMcpSession(
  session: Pick<McpSession, 'endpoint' | 'sessionId' | 'protocol'>,
  authorize: McpAuthorization,
  parentSignal?: AbortSignal,
): Promise<void> {
  if (!session.sessionId) return
  try {
    const timeout = AbortSignal.timeout(1_000)
    const signal = parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout
    const token = await authorize(signal, 'cleanup')
    signal.throwIfAborted()
    const headers = new Headers({
      'MCP-Session-Id': session.sessionId,
      'MCP-Protocol-Version': session.protocol ?? MCP_PROTOCOL,
    })
    setMcpBearer(headers, token)
    const response = await fetch(session.endpoint, {
      method: 'DELETE',
      headers,
      signal,
      redirect: 'error',
    })
    await response.body?.cancel().catch(() => undefined)
  } catch {}
}
