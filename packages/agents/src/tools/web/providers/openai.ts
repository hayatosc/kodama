import type { SearchActionCounts } from '../../../protocol.ts'
import { boundedSearch } from '../search-result.ts'
import type { SearchResult, SearchSource } from '../search-result.ts'
import { array, count, parseJson, record, text } from '../stream.ts'

/** `low` only when the catalog offers that effort. `null` hides it; a missing map cannot accept it. */
export function responsesReasoning(model: {
  reasoning?: boolean
  thinkingLevelMap?: { low?: string | null }
}): { reasoning: { effort: 'low' } } | undefined {
  if (!model.reasoning || !model.thinkingLevelMap || model.thinkingLevelMap.low === null) return
  return { reasoning: { effort: 'low' } }
}

export function responsesRequest(
  provider: 'openai' | 'xai',
  model: { id: string; reasoning?: boolean; thinkingLevelMap?: { low?: string | null } },
  query: string,
) {
  return {
    model: model.id,
    ...responsesReasoning(model),
    input: [
      {
        role: 'user',
        content: provider === 'openai' ? [{ type: 'input_text', text: query }] : query,
      },
    ],
    stream: true,
    store: false,
    tools: [{ type: 'web_search' }, ...(provider === 'xai' ? [{ type: 'x_search' }] : [])],
    tool_choice: 'required',
    include: ['web_search_call.action.sources'],
  }
}

function addCitation(sources: SearchSource[], value: unknown) {
  const annotation = record(value)
  if (annotation['type'] !== 'url_citation') return
  const citation = record(annotation['url_citation'] ?? annotation['urlCitation'] ?? annotation)
  const title = text(citation['title'] ?? '')
  // xAI puts the visible citation number here instead of the page title.
  sources.push({ url: text(citation['url']), title: /^\d+$/u.test(title) ? '' : title })
}

// xAI reports each X search as a custom tool call marked only by its call ID.
function isXSearch(item: Record<string, unknown>): boolean {
  const id = item['call_id']
  return item['type'] === 'custom_tool_call' && typeof id === 'string' && id.startsWith('xs_')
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
  // A partial snapshot can contain the page visit but omit the query that preceded it.
  const kinds = new Set(items.map((item) => item['type']))
  const calls = items.filter((item) => item['type'] === 'web_search_call')
  const ids = new Set(calls.map((call) => call['id']))
  const actions = new Set(calls.map((call) => record(call['action'])['type']))
  for (const item of streamed) {
    if (item['type'] !== 'web_search_call') {
      if (!kinds.has(item['type'])) items.push(item)
      continue
    }
    const repeated =
      item['id'] && !ids.has(undefined)
        ? ids.has(item['id'])
        : actions.has(record(item['action'])['type'])
    if (!repeated) items.push(item)
  }
  if (!items.length && !deltas)
    throw new Error('provider_response_invalid', { cause: 'empty_output' })
  return { items, deltas, citations, usage: record(completed['usage'] ?? {}) }
}

export function readResponses(
  events: readonly string[],
  diagnostics: { actions?: SearchActionCounts } = {},
): SearchResult {
  const { items, usage, deltas, citations } = completedOutput(events)
  let answer = ''
  const actions = { search: 0, open_page: 0, find_in_page: 0 }
  diagnostics.actions = actions
  const sources: SearchSource[] = []
  for (const output of items) {
    if (isXSearch(output)) {
      if (output['status'] === undefined || output['status'] === 'completed') actions.search++
      continue
    }
    if (output['type'] === 'web_search_call') {
      if (output['status'] !== 'completed')
        throw new Error('provider_response_invalid', { cause: 'search_status' })
      const action = record(output['action'])
      const type = action['type']
      // Page operations are not query evidence and their URLs must not grant web_fetch access.
      if (type === 'open_page' || type === 'find_in_page') {
        actions[type]++
        continue
      }
      if (type !== 'search')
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
      actions.search++
      for (const entry of array(action['sources'] ?? [])) {
        const source = record(entry)
        // OpenAI's own weather, sports and finance data has a name but no page.
        if (source['type'] === 'api') continue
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
  if (!actions.search) {
    if (actions.open_page || actions.find_in_page)
      throw new Error('provider_response_invalid', { cause: 'page_only' })
    throw new Error('search_not_performed')
  }
  if (!answer) answer = deltas
  if (!answer.trim()) throw new Error('provider_response_invalid', { cause: 'empty_answer' })
  return boundedSearch({
    answer,
    sources: sources.concat(citations),
    searchCount: actions.search,
    countKind: 'search_calls',
    inputTokens: count(usage['input_tokens']),
    outputTokens: count(usage['output_tokens']),
  })
}
