import { LARGE_TOOL_OUTPUT_BYTES } from '../../../shared/tool-output.ts'
import { boundedText, limitText, normalizeUrl } from '../../../shared/http/url.ts'

export interface SearchSource {
  url: string
  title: string
}

export interface SearchResult {
  answer: string
  sources: SearchSource[]
  searchCount: number | null
  countKind: 'search_calls' | 'provider_requests' | 'google_queries'
  inputTokens: number | null
  outputTokens: number | null
  answerTruncated: boolean
  sourcesTruncated: boolean
}

// Only whole host mentions grant a homepage. Never extract a suffix from an email,
// credentials, another URL's path, or a token cut short by the answer limit.
export function searchHomepages({
  answer,
  answerTruncated,
}: Pick<SearchResult, 'answer' | 'answerTruncated'>): string[] {
  const tokens = answer.split(/[\s「」『』（）【】：、。！？]+/u)
  if (answerTruncated) tokens.pop()
  const homepages = new Set<string>()
  for (const token of tokens) {
    if (token.length > 512) continue
    const mention = token
      .replace(/^\[[^\]]*\]\(/u, '(')
      .replace(/^[<"'`*([]+/u, '')
      .replace(/[>"'`*)\]]*[.,;!?]?$/u, '')
    const host = mention.replace(/^https:\/\//iu, '').replace(/\/$/u, '')
    if (
      host.length > 253 ||
      !/^(?:[a-z0-9-]{1,63}\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/iu.test(host)
    )
      continue
    try {
      homepages.add(normalizeUrl(`https://${host}/`))
    } catch {
      continue
    }
    if (homepages.size === 10) break
  }
  return [...homepages]
}

function searchSources(sources: readonly SearchSource[]): SearchSource[] {
  const seen = new Map<string, { index: number; hasTitle: boolean }>()
  const normalized: SearchSource[] = []
  for (const source of sources) {
    let url: string
    try {
      url = normalizeUrl(source.url)
    } catch {
      continue
    }
    const rawTitle = limitText(source.title.trim(), 300)
    const existing = seen.get(url)
    if (existing !== undefined) {
      const target = normalized[existing.index]
      if (target && !existing.hasTitle && rawTitle !== '') {
        target.title = rawTitle
        existing.hasTitle = true
      }
      continue
    }
    seen.set(url, { index: normalized.length, hasTitle: rawTitle !== '' })
    normalized.push({ url, title: rawTitle || limitText(url, 300) })
  }
  return normalized
}

export function externalEnvelope(
  tool: 'web_search' | 'web_fetch',
  ref: string,
  data: unknown,
): string {
  const result = JSON.stringify({
    type: 'untrusted_external_data',
    version: 1,
    source: { tool, ref },
    data,
  })
  if (new TextEncoder().encode(result).byteLength > LARGE_TOOL_OUTPUT_BYTES)
    throw new Error('result_too_large')
  return result
}

export function boundedSearch(
  result: Omit<SearchResult, 'answerTruncated' | 'sourcesTruncated'>,
): SearchResult {
  const sources = searchSources(result.sources)
  const { text: answer, truncated: answerTruncated } = boundedText(result.answer, 12_000)
  return {
    ...result,
    answer,
    sources: sources.slice(0, 20),
    answerTruncated,
    sourcesTruncated: sources.length > 20,
  }
}
