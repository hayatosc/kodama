/**
 * Helpers of the agent RPC tests: a scripted default model and SSE readers.
 *
 * @module
 */
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, expect, vi } from 'vite-plus/test'

/**
 * End an agent object's background work so it cannot reach a later test's mocks: delete its alarm
 * and drop its instance, aborting it when a request that never ends keeps eviction from finishing.
 * Its storage stays.
 */
export async function stopAgentObject(name: string): Promise<void> {
  const stub = env.AGENTS.getByName(name)
  await runInDurableObject(stub, (_, state) => state.storage.deleteAlarm())
  await evictDurableObject(stub).catch(() =>
    runInDurableObject(stub, (_, state) => state.abort('The test ended')).catch(() => undefined),
  )
}

/** The SSE text of a model answer of `text`. */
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

/** A model answer of `text`. */
export function modelResponse(text = 'Hello from Kodama'): Response {
  return new Response(modelResponseText(text), { headers: { 'Content-Type': 'text/event-stream' } })
}

/**
 * The error of a method that should reject, called inside the object; empty when it resolves.
 *
 * @remarks
 * Under the Vitest plugin, a Durable Object RPC that rejects leaves the object with an active
 * reference, so a later `evictDurableObject` on it times out after 30 seconds. Calling the method
 * inside the object checks the same rejection without that.
 */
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

/** Observe RPC thenable rejection immediately, avoiding workerd's rejected-proxy diagnostics. */
export function rpcRejection(promise: PromiseLike<unknown>): Promise<string> {
  return Promise.resolve(promise).then(
    () => 'accepted',
    (error: unknown) => String(error),
  )
}

/** Wait until the submission of `requestId` is done. */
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

/** Observe an internal inbox turn by its committed answer, not a public request ID. */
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

/** Wait for the scheduled execution receipt without using a public message key. */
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

/** Every model request answers `Hello from Kodama` unless a test mocks fetch itself. */
export function useMockModel(): void {
  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
  })
  afterEach(() => vi.restoreAllMocks())
}

/** Read SSE events from a stream one at a time. */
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
      return { type, data: JSON.parse(data) }
    },
  }
}

/** Decode a whole SSE text into its events. */
export function decodeEvents(text: string): { type: string; data: unknown }[] {
  return text
    .trim()
    .split('\n\n')
    .map((frame) => {
      const lines = frame.split('\n')
      const type = lines.find((line) => line.startsWith('event: '))?.slice(7)
      const data = lines.find((line) => line.startsWith('data: '))?.slice(6)
      if (!type || !data) throw new Error('Invalid SSE frame')
      return { type, data: JSON.parse(data) }
    })
}
