import { deadline as timed } from '../../../lib/deadline.ts'
import { boundedSearch } from '../search-result.ts'
import { array, count, decodeUtf8, parseJson, readBody, record, sseData, text } from '../stream.ts'
import { limitText, normalizeQuery, normalizeUrl } from '../url.ts'

const KEYLESS_PROVIDERS = ['exa', 'firecrawl', 'parallel', 'tavily'] as const

export type KeylessProvider = (typeof KEYLESS_PROVIDERS)[number]

interface KeylessSource {
  url: string
  title: string
  excerpt: string
}

export interface ProviderState {
  blockedUntil: number
  consecutive429: number
}

export interface KeylessAttempt {
  provider: KeylessProvider
  startedAt: number
  finishedAt: number
  status: number
  reason: string
  cooldown: number | null
  bytes: number | null
}

const ENDPOINTS: Record<KeylessProvider, string> = {
  exa: 'https://mcp.exa.ai/mcp',
  firecrawl: 'https://mcp.firecrawl.dev/v2/mcp',
  parallel: 'https://mcp.parallel.ai/mcp',
  tavily: 'https://api.tavily.com/search',
}

function mcpCall(name: string, args: Record<string, unknown>) {
  return {
    jsonrpc: '2.0' as const,
    id: 1,
    method: 'tools/call' as const,
    params: { name, arguments: args },
  }
}

function mcpResult(body: string, contentType: string, id = 1): Record<string, unknown> {
  const events = contentType.toLowerCase().startsWith('text/event-stream')
    ? sseData(body).map(parseJson)
    : [parseJson(body)]
  let result: Record<string, unknown> | undefined
  for (const value of events) {
    const event = record(value)
    if (event['jsonrpc'] !== '2.0') throw new Error('provider_response_invalid')
    if (event['id'] === undefined && typeof event['method'] === 'string') continue
    if (event['id'] !== id || event['error'] !== undefined || result) {
      throw new Error('provider_response_invalid')
    }
    result = record(event['result'])
    if (result['isError'] !== undefined && result['isError'] !== false) {
      throw new Error('provider_response_invalid')
    }
  }
  if (!result) throw new Error('provider_response_invalid')
  return result
}

function mcpText(result: Record<string, unknown>): string {
  return array(result['content'])
    .map((value) => {
      const block = record(value)
      if (block['type'] !== 'text') throw new Error('provider_response_invalid')
      return text(block['text'])
    })
    .join('\n')
}

function normalizeSources(results: KeylessSource[]): KeylessSource[] {
  const seen = new Set<string>()
  const valid = results.flatMap((result) => {
    let url: string
    try {
      url = normalizeUrl(result.url)
    } catch {
      return []
    }
    if (seen.has(url)) return []
    seen.add(url)
    return [
      {
        url,
        title: limitText(result.title || url, 300),
        excerpt: limitText(result.excerpt, 12_000),
      },
    ]
  })
  if (results.length && !valid.length) throw new Error('provider_response_invalid')
  return valid
}

export function keylessResults(provider: KeylessProvider, body: string, contentType: string) {
  let sessionId: string | undefined
  let results: KeylessSource[]
  if (provider === 'tavily') {
    results = array(record(parseJson(body))['results']).map((value) => {
      const source = record(value)
      return {
        url: text(source['url']),
        title: text(source['title'] ?? ''),
        excerpt: text(source['content'] ?? ''),
      }
    })
  } else {
    const result = mcpResult(body, contentType, 1)
    if (provider === 'exa' && result['structuredContent'] === undefined) {
      const rawText = mcpText(result)
      results = rawText.split('\n\n---\n\n').map((part) => {
        const url = /^URL: (.+)$/mu.exec(part)?.[1]
        const title = /^Title: (.*)$/mu.exec(part)?.[1] ?? ''
        const excerpt = /^(?:Highlights|Text): ([\s\S]*)$/mu.exec(part)?.[1]
        if (!url || excerpt === undefined) throw new Error('provider_response_invalid')
        return { url, title, excerpt }
      })
    } else {
      const parsed = record(result['structuredContent'] ?? parseJson(mcpText(result)))
      if (provider === 'parallel' && parsed['session_id'] !== undefined) {
        const session = text(parsed['session_id'])
        if (!/^[A-Za-z0-9_-]{1,256}$/u.test(session)) throw new Error('provider_response_invalid')
        sessionId = session
      }
      if (provider === 'firecrawl' && parsed['success'] !== true) {
        throw new Error('provider_response_invalid')
      }
      const rows = provider === 'firecrawl' ? record(parsed['data'])['web'] : parsed['results']
      results = array(rows).map((value) => {
        const source = record(value)
        const excerpt =
          provider === 'parallel'
            ? array(source['excerpts']).map(text).join('\n')
            : provider === 'firecrawl'
              ? text(source['description'] ?? '')
              : typeof source['highlights'] === 'string'
                ? source['highlights']
                : source['highlights'] !== undefined
                  ? array(source['highlights']).map(text).join('\n')
                  : text(source['text'] ?? '')
        return { url: text(source['url']), title: text(source['title'] ?? ''), excerpt }
      })
    }
  }
  return { results: normalizeSources(results), sessionId }
}

export function cooldown(
  provider: KeylessProvider,
  previous: number,
  retryAfter: string | null,
  wait: number | null,
  now: number,
): number {
  const parsed =
    retryAfter === null
      ? NaN
      : /^\d+$/u.test(retryAfter.trim())
        ? now + Number(retryAfter) * 1_000
        : Date.parse(retryAfter)
  const structured = wait === null ? NaN : now + wait * 1_000
  const resets = [parsed, structured].filter((value) => Number.isFinite(value) && value >= 0)
  const fallback =
    provider === 'exa' || provider === 'firecrawl'
      ? 86_400_000
      : Math.min(86_400_000, 3_600_000 * 2 ** Math.min(previous, 5))
  return resets.length ? Math.max(now + 60_000, ...resets) : now + fallback
}

/** Several public sites, Wikipedia among them, refuse a client that does not name itself. */
export const WEB_USER_AGENT = 'kodama/0.0.0'

export function keylessRequest(provider: KeylessProvider, query: string, sessionId?: string) {
  const headers = new Headers({
    'content-type': 'application/json',
    'user-agent': WEB_USER_AGENT,
    accept: 'application/json, text/event-stream',
  })
  let body: unknown
  if (provider === 'tavily') {
    headers.set('accept', 'application/json')
    headers.set('X-Tavily-Access-Mode', 'keyless')
    headers.set('X-Client-Name', 'kodama')
    body = {
      query,
      search_depth: 'basic',
      chunks_per_source: 3,
      max_results: 8,
      include_answer: false,
      include_raw_content: false,
    }
  } else if (provider === 'exa') {
    body = mcpCall('web_search_exa', { query, numResults: 8 })
  } else if (provider === 'firecrawl') {
    body = mcpCall('firecrawl_search', { query, limit: 8 })
  } else {
    body = mcpCall('web_search', {
      objective: query,
      search_queries: [query],
      ...(sessionId ? { session_id: sessionId } : {}),
    })
  }
  return { endpoint: ENDPOINTS[provider], headers, body: JSON.stringify(body) }
}

export async function keylessSearch(
  query: string,
  signal: AbortSignal,
  state: (provider: KeylessProvider) => ProviderState | undefined,
  beforeSend: (provider: KeylessProvider, signal: AbortSignal) => Promise<void>,
  finish: (attempt: KeylessAttempt, next: ProviderState | undefined) => void,
  sessionId?: string,
  skip: (provider: KeylessProvider) => void = () => {},
) {
  const normalized = normalizeQuery(query)
  using limit = timed(15_000, signal)
  const deadline = limit.signal
  const skippedProviders: KeylessProvider[] = []
  const attempts: KeylessAttempt[] = []
  let totalBytes = 0
  let failure: unknown
  for (const provider of KEYLESS_PROVIDERS) {
    deadline.throwIfAborted()
    const previous = state(provider)
    if (previous && previous.blockedUntil > Date.now()) {
      skippedProviders.push(provider)
      skip(provider)
      continue
    }
    const request = keylessRequest(provider, normalized, sessionId)
    await beforeSend(provider, deadline)
    using attemptLimit = timed(5_000, deadline)
    const attemptSignal = attemptLimit.signal
    const startedAt = Date.now()
    let settled = false
    const settle = (attempt: KeylessAttempt, next: ProviderState | undefined) => {
      settled = true
      attempts.push(attempt)
      finish(attempt, next)
    }
    let status = 0
    let received: number | null = null
    let blockedUntil: number | null = null
    try {
      const response = await fetch(request.endpoint, {
        method: 'POST',
        headers: request.headers,
        body: request.body,
        redirect: 'manual',
        signal: attemptSignal,
      })
      status = response.status
      if (status === 429) {
        blockedUntil = cooldown(
          provider,
          previous?.consecutive429 ?? 0,
          response.headers.get('retry-after'),
          null,
          Date.now(),
        )
      }
      const bytes = await readBody(
        response,
        Math.min(256 * 1_024, 512 * 1_024 - totalBytes),
        attemptSignal,
        (count) => {
          received = count
        },
      )
      received = bytes.byteLength
      if (response.status === 429) {
        let wait: number | null = null
        if (provider === 'tavily') {
          try {
            wait = count(
              record(record(parseJson(decodeUtf8(bytes)))['error'])['retry_after_seconds'],
            )
          } catch {}
        }
        const until = cooldown(
          provider,
          previous?.consecutive429 ?? 0,
          response.headers.get('retry-after'),
          wait,
          Date.now(),
        )
        const attempt: KeylessAttempt = {
          provider,
          startedAt,
          finishedAt: Date.now(),
          status: response.status,
          reason: 'rate_limited',
          cooldown: until,
          bytes: bytes.byteLength,
        }
        settle(attempt, {
          blockedUntil: until,
          consecutive429: (previous?.consecutive429 ?? 0) + 1,
        })
        continue
      }
      if (!response.ok) {
        settle(
          {
            provider,
            startedAt,
            finishedAt: Date.now(),
            status: response.status,
            reason: 'provider_failed',
            cooldown: null,
            bytes: bytes.byteLength,
          },
          undefined,
        )
        throw new Error('provider_failed')
      }
      const parsed = keylessResults(
        provider,
        decodeUtf8(bytes),
        response.headers.get('content-type') ?? '',
      )
      const attempt: KeylessAttempt = {
        provider,
        startedAt,
        finishedAt: Date.now(),
        status: response.status,
        reason: 'succeeded',
        cooldown: null,
        bytes: bytes.byteLength,
      }
      settle(attempt, { blockedUntil: 0, consecutive429: 0 })
      return {
        result: boundedSearch({
          answer: parsed.results
            .map(
              (source, index) => `${index + 1}. ${source.title}\n${source.url}\n${source.excerpt}`,
            )
            .join('\n\n'),
          sources: parsed.results,
          searchCount: attempts.length,
          countKind: 'provider_requests',
          inputTokens: null,
          outputTokens: null,
        }),
        provider,
        model: null,
        api: provider === 'tavily' ? 'keyless-rest' : 'keyless-mcp',
        fetchedAt: new Date().toISOString(),
        attempts,
        skippedProviders,
        sessionId: parsed.sessionId,
      }
    } catch (error) {
      if (!settled) {
        settle(
          {
            provider,
            startedAt,
            finishedAt: Date.now(),
            status,
            reason: attemptSignal.aborted ? 'timeout' : 'provider_response_invalid',
            cooldown: blockedUntil,
            bytes: received,
          },
          blockedUntil === null
            ? undefined
            : {
                blockedUntil,
                consecutive429: (previous?.consecutive429 ?? 0) + 1,
              },
        )
      }
      deadline.throwIfAborted()
      failure = error
    } finally {
      totalBytes += received ?? 0
    }
  }
  if (failure !== undefined) throw failure
  const retryAt = Math.min(
    ...KEYLESS_PROVIDERS.map((provider) => state(provider)?.blockedUntil ?? Infinity),
  )
  return { error: 'search_rate_limited' as const, retryAt, attempts, skippedProviders }
}
