import { boundedSearch } from '../search-result.ts'
import type { SearchResult, SearchSource } from '../search-result.ts'
import { array, count, parseJson, record, text } from '../stream.ts'

export function responsesRequest(provider: 'openai' | 'xai', model: string, query: string) {
  return {
    model,
    input: [
      {
        role: 'user',
        content: provider === 'openai' ? [{ type: 'input_text', text: query }] : query,
      },
    ],
    stream: true,
    store: false,
    tools: [{ type: 'web_search' }],
    tool_choice: 'required',
    include: ['web_search_call.action.sources'],
  }
}

function addCitation(sources: SearchSource[], value: unknown) {
  const annotation = record(value)
  if (annotation['type'] !== 'url_citation') return
  const citation = record(annotation['url_citation'] ?? annotation['urlCitation'] ?? annotation)
  sources.push({ url: text(citation['url']), title: text(citation['title'] ?? '') })
}

function completedOutput(events: readonly string[]) {
  const streamed: Record<string, unknown>[] = []
  const citations: SearchSource[] = []
  let deltas = ''
  let completed: Record<string, unknown> | undefined
  for (const data of events) {
    if (data === '[DONE]') continue
    if (completed) throw new Error('provider_response_invalid')
    const event = record(parseJson(data))
    switch (text(event['type'])) {
      case 'error':
      case 'response.failed':
      case 'response.incomplete':
        throw new Error('provider_response_invalid', { cause: 'stream_failure' })
      case 'response.output_text.delta':
        deltas += text(event['delta'])
        break
      case 'response.output_text.annotation.added':
        addCitation(citations, event['annotation'])
        break
      case 'response.output_item.done':
        streamed.push(record(event['item']))
        break
      case 'response.done':
      case 'response.completed':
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
  const items = completed['output'] === undefined ? [] : array(completed['output']).map(record)
  // A terminal snapshot may repeat all, some, or none of the completed item kinds.
  const kinds = new Set(items.map((item) => item['type']))
  for (const item of streamed) if (!kinds.has(item['type'])) items.push(item)
  if (!items.length && !deltas)
    throw new Error('provider_response_invalid', { cause: 'empty_output' })
  return { items, deltas, citations, usage: record(completed['usage'] ?? {}) }
}

export function readResponses(events: readonly string[]): SearchResult {
  const { items, usage, deltas, citations } = completedOutput(events)
  let answer = ''
  let searches = 0
  const sources: SearchSource[] = []
  for (const output of items) {
    if (output['type'] === 'web_search_call') {
      if (output['status'] !== 'completed')
        throw new Error('provider_response_invalid', { cause: 'search_status' })
      const action = record(output['action'])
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
        for (const annotation of array(block['annotations'] ?? [])) addCitation(sources, annotation)
      }
    }
  }
  if (!searches) throw new Error('search_not_performed')
  if (!answer) answer = deltas
  if (!answer.trim()) throw new Error('provider_response_invalid', { cause: 'empty_answer' })
  return boundedSearch({
    answer,
    sources: sources.concat(citations),
    searchCount: searches,
    countKind: 'search_calls',
    inputTokens: count(usage['input_tokens']),
    outputTokens: count(usage['output_tokens']),
  })
}
