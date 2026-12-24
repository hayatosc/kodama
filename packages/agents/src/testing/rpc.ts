import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, expect, vi } from 'vite-plus/test'
import { isAgentSendEvent } from '../events.ts'
import { isRecord } from '../lib/record.ts'
import {
  modelResponse,
  requestBody,
  toolCallResponse,
  toolOutputs,
  type ToolCall,
} from './model.ts'

function itemText(item: unknown): string {
  if (!isRecord(item)) return ''
  const parts: string[] = []
  const collect = (value: unknown): void => {
    if (typeof value === 'string') parts.push(value)
    else if (Array.isArray(value)) for (const entry of value) collect(entry)
    else if (isRecord(value)) {
      if (typeof value.text === 'string') parts.push(value.text)
      if (value.content !== undefined) collect(value.content)
    }
  }
  collect(item.content)
  return parts.join('')
}

function markerPosition(
  body: string,
  marker: string,
): { index: number; outputs: string[] } | undefined {
  const parsed: unknown = JSON.parse(body)
  if (!isRecord(parsed) || !Array.isArray(parsed.input)) return undefined
  let index = -1
  for (let position = 0; position < parsed.input.length; position++) {
    const item = parsed.input[position]
    if (isRecord(item) && item.role === 'user' && itemText(item).includes(marker)) index = position
  }
  if (index < 0) return undefined
  const outputs: string[] = []
  for (const item of parsed.input.slice(index + 1)) {
    if (!isRecord(item) || item.type !== 'function_call_output' || !('output' in item)) continue
    outputs.push(typeof item.output === 'string' ? item.output : JSON.stringify(item.output))
  }
  return { index, outputs }
}

export function mockToolCall(marker: string, call: ToolCall): void {
  const previous = vi.mocked(fetch).getMockImplementation()
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const body = requestBody(init)
    const position = markerPosition(body, marker)
    if (position !== undefined && position.outputs.length === 0) return toolCallResponse(call)
    return previous ? previous(input, init) : modelResponse()
  })
}

export function toolOutputsFor(marker: string): string[] {
  const calls = vi.mocked(fetch).mock.calls.filter((call) => requestBody(call[1]).includes(marker))
  for (const call of calls.toReversed()) {
    const position = markerPosition(requestBody(call[1]), marker)
    if (position !== undefined && position.outputs.length > 0) return position.outputs
  }
  return []
}

export async function invokeTool(
  agentId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const requestId = crypto.randomUUID()
  const marker = `Call ${name} ${requestId}`
  mockToolCall(marker, { name, arguments: args })
  await exports.default.sendMessage(agentId, { requestId, content: marker })
  await waitForAnswer(agentId, requestId)
  const result = toolOutputsFor(marker).at(-1)
  if (result === undefined) throw new Error('Missing tool result')
  return result
}

export async function stopAgentObject(name: string): Promise<void> {
  const stub = env.AGENTS.getByName(name)
  await runInDurableObject(stub, (_, state) => state.storage.deleteAlarm())
  await evictDurableObject(stub).catch(() =>
    runInDurableObject(stub, (_, state) => state.abort('The test ended')).catch(() => undefined),
  )
}

export function modelResponseText(text = 'Hello from Kodama'): string {
  const item = {
    type: 'message',
    id: 'msg_test',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  }
  const events = [
    { type: 'response.created', response: { id: 'resp_test' } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
    { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: text },
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: {
        id: 'resp_test',
        status: 'completed',
        output: [item],
        usage: { input_tokens: 5, output_tokens: 4, total_tokens: 9 },
      },
    },
  ]
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
}

export function modelResponse(text = 'Hello from Kodama'): Response {
  return new Response(modelResponseText(text), { headers: { 'Content-Type': 'text/event-stream' } })
}

export function rejectionInObject<O extends Rpc.DurableObjectBranded>(
  stub: DurableObjectStub<O>,
  call: (instance: O) => Promise<unknown>,
): Promise<string> {
  return runInDurableObject(stub, (instance) =>
    call(instance).then(
      () => '',
      (error: unknown) => String(error),
    ),
  )
}

export function rpcRejection(promise: PromiseLike<unknown>): Promise<string> {
  return Promise.resolve(promise).then(
    () => 'accepted',
    (error: unknown) => String(error),
  )
}

export async function waitForAnswer(agentId: string, requestId: string) {
  await expect
    .poll(
      async () => {
        using result = await exports.default.submission(agentId, requestId)
        return result?.submission.status
      },
      { timeout: 10_000 },
    )
    .toBe('done')
}

export async function waitForAssistantText(agentId: string, text: string) {
  await expect
    .poll(
      async () => {
        using result = await exports.default.snapshot(agentId)
        return result.snapshot.messages.at(-1)
      },
      { timeout: 10_000 },
    )
    .toMatchObject({ role: 'assistant', text })
}

export async function waitForScheduledRun(agentId: string, taskId: string, nominalAt: number) {
  await expect
    .poll(
      async () => {
        const { tasks } = await exports.default.scheduledTasks(agentId)
        return tasks.find((task) => task.taskId === taskId)?.latest
      },
      { timeout: 10_000 },
    )
    .toMatchObject({ nominalAt, outcome: 'done' })
}

export function useMockModel(): void {
  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
  })
  afterEach(() => vi.restoreAllMocks())
}

export function readEvents(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  return {
    cancel: () => reader.cancel(),
    async next(): Promise<{ type: string; data: unknown }> {
      while (!buffer.includes('\n\n')) {
        const chunk = await reader.read()
        if (chunk.done) throw new Error('Event stream ended unexpectedly')
        buffer += decoder.decode(chunk.value, { stream: true })
      }
      const boundary = buffer.indexOf('\n\n')
      const frame = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)
      const type = frame
        .split('\n')
        .find((line) => line.startsWith('event: '))
        ?.slice(7)
      const data = frame
        .split('\n')
        .find((line) => line.startsWith('data: '))
        ?.slice(6)
      if (!type || !data) throw new Error('Invalid SSE frame')
      return checkedEvent(type, data)
    },
  }
}

export function decodeEvents(text: string): { type: string; data: unknown }[] {
  return text
    .trim()
    .split('\n\n')
    .map((frame) => {
      const lines = frame.split('\n')
      const type = lines.find((line) => line.startsWith('event: '))?.slice(7)
      const data = lines.find((line) => line.startsWith('data: '))?.slice(6)
      if (!type || !data) throw new Error('Invalid SSE frame')
      return checkedEvent(type, data)
    })
}

/** Every frame a test reads must satisfy the event contract the UI decodes. */
function checkedEvent(type: string, data: string): { type: string; data: unknown } {
  const event: unknown = JSON.parse(data)
  if (!isAgentSendEvent(event) || event.type !== type)
    throw new Error(`Event frame breaks the event contract: ${data.slice(0, 200)}`)
  return { type, data: event }
}
