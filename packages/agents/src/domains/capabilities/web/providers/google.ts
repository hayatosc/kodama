import { boundedSearch } from '../search-result.ts'
import type { SearchSource } from '../search-result.ts'
import { array, count, parseJson, record, text } from '../../../../shared/http/stream.ts'

/** Same id rule as pi-ai `usesGoogleThinkingLevel`: discrete level, not a token budget. */
function usesGoogleThinkingLevel(id: string): boolean {
  const modelId = id.toLowerCase()
  const major = /gemini(?:-live)?-(\d+)/.exec(modelId)?.[1]
  return (
    /gemini-3(?:\.\d+)?-(?:pro|flash)/.test(modelId) ||
    (major === undefined ? 0 : Number(major)) >= 4 ||
    modelId === 'gemini-flash-latest' ||
    modelId === 'gemini-flash-lite-latest' ||
    /gemma-?4/.test(modelId)
  )
}

/** One thinking control. Gemini rejects a request that sends both fields. */
export function googleThinking(model: {
  id: string
  reasoning?: boolean
  thinkingLevelMap?: { minimal?: string | null }
}):
  | {
      generationConfig: {
        thinkingConfig: { thinkingLevel: 'MINIMAL' | 'LOW' } | { thinkingBudget: number }
      }
    }
  | undefined {
  if (!model.reasoning) return
  if (usesGoogleThinkingLevel(model.id)) {
    // REST JSON uses the proto enum names, the same strings the GenAI SDK sends.
    const thinkingLevel = model.thinkingLevelMap?.minimal !== null ? 'MINIMAL' : 'LOW'
    return { generationConfig: { thinkingConfig: { thinkingLevel } } }
  }
  // 2.5 Pro rejects a zero budget. Pi's budget table uses the same id check.
  const thinkingBudget = model.id.toLowerCase().includes('2.5-pro') ? 128 : 0
  return { generationConfig: { thinkingConfig: { thinkingBudget } } }
}

export function googleRequest(
  query: string,
  model?: { id: string; reasoning?: boolean; thinkingLevelMap?: { minimal?: string | null } },
) {
  return {
    contents: [{ role: 'user', parts: [{ text: query }] }],
    tools: [{ google_search: {} }],
    ...(model ? googleThinking(model) : {}),
  }
}

export function readGoogle(events: readonly string[]) {
  let answer = ''
  let finished = false
  let grounding: Record<string, unknown> | undefined
  let usage: Record<string, unknown> = {}
  for (const data of events) {
    const event = record(parseJson(data))
    if (event['error'] !== undefined) throw new Error('provider_response_invalid')
    if (event['usageMetadata'] !== undefined) usage = record(event['usageMetadata'])
    for (const value of array(event['candidates'] ?? [])) {
      const candidate = record(value)
      if (candidate['index'] !== undefined && candidate['index'] !== 0) {
        throw new Error('provider_response_invalid')
      }
      if (candidate['content'] !== undefined) {
        for (const partValue of array(record(candidate['content'])['parts'])) {
          const part = record(partValue)
          if (part['thought'] === true) continue
          if (part['text'] !== undefined) answer += text(part['text'])
        }
      }
      if (candidate['groundingMetadata'] !== undefined) {
        grounding = record(candidate['groundingMetadata'])
      }
      if (candidate['finishReason'] !== undefined) {
        if (candidate['finishReason'] !== 'STOP') throw new Error('provider_response_invalid')
        finished = true
      }
    }
  }
  if (!finished || !answer.trim()) throw new Error('provider_response_invalid')
  if (!grounding) throw new Error('search_not_performed')
  const queries = array(grounding['webSearchQueries'] ?? []).map(text)
  const chunks = array(grounding['groundingChunks'] ?? [])
  if (!queries.length && !chunks.length) throw new Error('search_not_performed')
  const sources: SearchSource[] = chunks.map((value) => {
    const web = record(record(value)['web'])
    return { url: text(web['uri']), title: text(web['title'] ?? '') }
  })
  const candidates = count(usage['candidatesTokenCount'])
  const thoughts = count(usage['thoughtsTokenCount'])
  const outputTokens =
    candidates === null && thoughts === null ? null : (candidates ?? 0) + (thoughts ?? 0)
  return {
    result: boundedSearch({
      answer,
      sources,
      searchCount: queries.length || null,
      countKind: 'google_queries',
      inputTokens: count(usage['promptTokenCount']),
      outputTokens,
    }),
  }
}
