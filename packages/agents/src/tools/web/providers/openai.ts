/**
 * OpenAI and xAI Responses search dialects; query-only and no continuation.
 *
 * @see docs/agents.md — Web Tools
 * @module
 */
import { boundedSearch } from '../search-result.ts'
import type { SearchResult, SearchSource } from '../search-result.ts'
import { array, count, parseJson, record, text } from '../stream.ts'

/** Build a fixed search request without history, reasoning parameters, or other tools. */
export function responsesRequest(provider: 'openai' | 'xai', model: string, query: string) {
  return {
    model,
    // ChatGPT plan usage requires array input, which also works with OpenAI API keys.
    input: provider === 'openai' ? [{ role: 'user', content: query }] : query,
    stream: true,
    store: false,
    tools: [{ type: 'web_search' }],
    tool_choice: 'required',
    include: ['web_search_call.action.sources'],
  }
}

function completedOutput(events: readonly string[]) {
  const streamed: unknown[] = []
  let completed: Record<string, unknown> | undefined
  for (const data of events) {
    if (data === '[DONE]') continue
    const event = record(parseJson(data))
    switch (text(event['type'])) {
      case 'error':
      case 'response.failed':
      case 'response.incomplete':
        throw new Error('provider_response_invalid', { cause: 'stream_failure' })
      case 'response.output_item.done':
        if (completed) throw new Error('provider_response_invalid')
        streamed.push(record(event['item']))
        break
      case 'response.completed':
        if (completed) throw new Error('provider_response_invalid')
        completed = record(event['response'])
        break
    }
  }
  if (
    !completed ||
    (completed['status'] !== undefined && completed['status'] !== 'completed') ||
    completed['error'] != null
  ) {
    throw new Error('provider_response_invalid', { cause: 'completion' })
  }
  // ChatGPT may send only usage at completion. Never mix a terminal copy with the
  // streamed items, or count partial output_item.added events as completed searches.
  const output = completed['output'] === undefined ? [] : array(completed['output'])
  if (!output.length && !streamed.length)
    throw new Error('provider_response_invalid', { cause: 'empty_output' })
  return { items: output.length ? output : streamed, usage: record(completed['usage'] ?? {}) }
}

/** Require a complete response and completed search calls; never accept answer-only output. */
export function readResponses(events: readonly string[]): SearchResult {
  const { items, usage } = completedOutput(events)
  let answer = ''
  let searches = 0
  const sources: SearchSource[] = []
  for (const item of items) {
    const output = record(item)
    if (output['type'] === 'web_search_call') {
      if (output['status'] !== 'completed')
        throw new Error('provider_response_invalid', { cause: 'search_status' })
      const action = record(output['action'])
      // This validates returned evidence, not provider-side retrieval prevention.
      if (action['type'] !== 'search')
        throw new Error('provider_response_invalid', { cause: 'search_action' })
      if (action['query'] !== undefined && !text(action['query']).trim()) {
        throw new Error('provider_response_invalid')
      }
      if (action['queries'] !== undefined) {
        const queries = array(action['queries']).map(text)
        if (!queries.length || queries.some((query) => !query.trim())) {
          throw new Error('provider_response_invalid')
        }
      }
      searches++
      for (const entry of array(action['sources'] ?? [])) {
        const source = record(entry)
        sources.push({ url: text(source['url']), title: text(source['title'] ?? '') })
      }
    }
    if (output['type'] === 'message') {
      if (output['status'] !== undefined && output['status'] !== 'completed')
        throw new Error('provider_response_invalid', { cause: 'message_status' })
      for (const entry of array(output['content'])) {
        const block = record(entry)
        if (block['type'] !== 'output_text') continue
        answer += text(block['text'])
        for (const annotation of array(block['annotations'] ?? [])) {
          const citation = record(annotation)
          if (citation['type'] === 'url_citation') {
            sources.push({ url: text(citation['url']), title: text(citation['title'] ?? '') })
          }
        }
      }
    }
  }
  if (!searches) throw new Error('search_not_performed')
  if (!answer.trim()) throw new Error('provider_response_invalid', { cause: 'empty_answer' })
  return boundedSearch({
    answer,
    sources,
    searchCount: searches,
    countKind: 'search_calls',
    inputTokens: count(usage['input_tokens']),
    outputTokens: count(usage['output_tokens']),
  })
}
