import type { Models } from '@earendil-works/pi-ai'
import { vi } from 'vite-plus/test'
import { isRecord } from '../lib/record.ts'

export function retireModel(models: Models, provider: string, modelId: string): void {
  const lookup = models.getModel.bind(models)
  vi.spyOn(models, 'getModel').mockImplementation((p, id) =>
    p === provider && id === modelId ? undefined : lookup(p, id),
  )
}

type SseEvent = { type: string; [field: string]: unknown }

function stream(events: readonly SseEvent[]): Response {
  const body = events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('')
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
}

const usage = { input_tokens: 5, output_tokens: 4, total_tokens: 9 }

export function textResponse(text: string, inputTokens = usage.input_tokens): Response {
  const reported = { input_tokens: inputTokens, output_tokens: 4, total_tokens: inputTokens + 4 }
  const item = {
    type: 'message',
    id: 'msg_test',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  }
  return stream([
    { type: 'response.created', response: { id: 'resp_test' } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
    { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: text },
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: { id: 'resp_test', status: 'completed', output: [item], usage: reported },
    },
  ])
}

export function remarkAndAnswerResponse(remark: string, answer: string): Response {
  const items = [
    { text: remark, phase: 'commentary' },
    { text: answer, phase: 'final_answer' },
  ].map(({ text, phase }) => ({
    type: 'message',
    id: `msg_${phase}`,
    role: 'assistant',
    status: 'completed',
    phase,
    content: [{ type: 'output_text', text, annotations: [] }],
  }))
  return stream([
    { type: 'response.created', response: { id: 'resp_test' } },
    ...items.flatMap((item, index) => [
      { type: 'response.output_item.added', output_index: index, item: { ...item, content: [] } },
      {
        type: 'response.output_text.delta',
        output_index: index,
        content_index: 0,
        delta: item.content[0]?.text,
      },
      { type: 'response.output_item.done', output_index: index, item },
    ]),
    {
      type: 'response.completed',
      response: { id: 'resp_test', status: 'completed', output: items, usage },
    },
  ])
}

export interface ToolCall {
  name: string
  arguments: Record<string, unknown>
}

export function toolCallResponse(call: ToolCall, ...additional: ToolCall[]): Response {
  const output = [call, ...additional].map((tool) => {
    const id = `fc_${crypto.randomUUID().replaceAll('-', '')}`
    const callId = `call_${crypto.randomUUID().replaceAll('-', '')}`
    const args = JSON.stringify(tool.arguments)
    return {
      type: 'function_call',
      id,
      call_id: callId,
      name: tool.name,
      arguments: args,
      status: 'completed',
    }
  })
  return stream([
    { type: 'response.created', response: { id: 'resp_tool' } },
    ...output.flatMap((item, index) => [
      {
        type: 'response.output_item.added',
        output_index: index,
        item: { ...item, arguments: '', status: 'in_progress' },
      },
      {
        type: 'response.function_call_arguments.delta',
        output_index: index,
        item_id: item.id,
        delta: item.arguments,
      },
      {
        type: 'response.function_call_arguments.done',
        output_index: index,
        item_id: item.id,
        arguments: item.arguments,
      },
      { type: 'response.output_item.done', output_index: index, item },
    ]),
    {
      type: 'response.completed',
      response: { id: 'resp_tool', status: 'completed', output, usage },
    },
  ])
}

export function requestBody(init: RequestInit | undefined): string {
  return typeof init?.body === 'string' ? init.body : ''
}

export function toolResults(body: string): number {
  return body.split('"function_call_output"').length - 1
}

export function toolOutputs(body: string): string[] {
  const parsed: unknown = JSON.parse(body)
  if (!isRecord(parsed) || !Array.isArray(parsed.input)) return []
  const texts: string[] = []
  for (const item of parsed.input) {
    if (!isRecord(item) || item.type !== 'function_call_output' || !('output' in item)) continue
    texts.push(typeof item.output === 'string' ? item.output : JSON.stringify(item.output))
  }
  return texts
}

export function isSummaryRequest(body: string): boolean {
  return body.includes('The messages above are a conversation to summarize')
}

export function isMemoryAgentRequest(body: string): boolean {
  return body.includes('You keep the long-term memory of the Kodama agents')
}

export function textAndToolCallResponse(text: string, call: ToolCall): Response {
  const messageItem = {
    type: 'message',
    id: 'msg_test',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  }
  const fcId = `fc_${crypto.randomUUID().replaceAll('-', '')}`
  const callId = `call_${crypto.randomUUID().replaceAll('-', '')}`
  const args = JSON.stringify(call.arguments)
  const fcItem = {
    type: 'function_call',
    id: fcId,
    call_id: callId,
    name: call.name,
    arguments: args,
    status: 'completed',
  }
  return stream([
    { type: 'response.created', response: { id: 'resp_mixed' } },
    { type: 'response.output_item.added', output_index: 0, item: { ...messageItem, content: [] } },
    { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: text },
    { type: 'response.output_item.done', output_index: 0, item: messageItem },
    {
      type: 'response.output_item.added',
      output_index: 1,
      item: { ...fcItem, arguments: '', status: 'in_progress' },
    },
    { type: 'response.function_call_arguments.delta', output_index: 1, item_id: fcId, delta: args },
    {
      type: 'response.function_call_arguments.done',
      output_index: 1,
      item_id: fcId,
      arguments: args,
    },
    { type: 'response.output_item.done', output_index: 1, item: fcItem },
    {
      type: 'response.completed',
      response: { id: 'resp_mixed', status: 'completed', output: [messageItem, fcItem], usage },
    },
  ])
}
