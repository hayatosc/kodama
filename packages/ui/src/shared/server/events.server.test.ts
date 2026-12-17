import { describe, expect, it, vi } from 'vite-plus/test'
import { agentFrame, mergeAgentEvents, sseFrames } from './events.server.js'

function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
}

function openStream(text: string) {
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text))
    },
    cancel() {
      cancelled = true
    },
  })
  return { stream, cancelled: () => cancelled }
}

async function text(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text()
}

describe('sseFrames', () => {
  it('reads named events across chunk boundaries and CRLF', async () => {
    const frames = []
    for await (const frame of sseFrames(
      streamOf('event: snapshot\r\ndata: {"type":"snap', 'shot"}\r\n\r\n: comment\n\ndata: x\n\n'),
    ))
      frames.push(frame)
    expect(frames).toEqual([
      { event: 'snapshot', data: '{"type":"snapshot"}' },
      { event: 'message', data: 'x' },
    ])
  })

  it('keeps one event together when a CRLF is split between chunks', async () => {
    const frames = []
    for await (const frame of sseFrames(streamOf('data: a\r', '\ndata: b\r', '\n\r', '\n')))
      frames.push(frame)
    expect(frames).toEqual([{ event: 'message', data: 'a\nb' }])
  })
})

describe('mergeAgentEvents', () => {
  it('tags each upstream event with its agent and closes when an upstream ends', async () => {
    const lasting = openStream('event: snapshot\ndata: {"type":"snapshot"}\n\n')
    const merged = mergeAgentEvents(
      [
        { agentId: 'a', open: async () => lasting.stream },
        {
          agentId: 'b',
          open: async () => streamOf('event: run_end\ndata: {"type":"run_end"}\n\n'),
        },
      ],
      { heartbeatMs: 60_000 },
    )
    const output = await text(merged)
    expect(output).toContain(agentFrame('b', '{"type":"run_end"}'))
    expect(lasting.cancelled()).toBe(true)
  })

  it('stops pulling a busy upstream until the browser consumes frames', async () => {
    let pulls = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${++pulls}\n\n`))
        if (pulls === 100) controller.close()
      },
    })
    const reader = mergeAgentEvents([{ agentId: 'a', open: async () => stream }]).getReader()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(pulls).toBeLessThan(5)
    for (let i = 1; i <= 10; i++) {
      const next = await reader.read()
      expect(new TextDecoder().decode(next.value)).toBe(agentFrame('a', String(i)))
    }
    await reader.cancel()
  })

  it('closes when an upstream cannot be opened, and cancels the others with the client', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failed = mergeAgentEvents([
      {
        agentId: 'a',
        open: async () => {
          throw new Error('agent_unavailable')
        },
      },
    ])
    expect(await text(failed)).toBe('')
    expect(logged).toHaveBeenCalledWith(
      'Agent event stream failed (a):',
      new Error('agent_unavailable'),
    )
    logged.mockRestore()

    const lasting = openStream('event: snapshot\ndata: {}\n\n')
    const merged = mergeAgentEvents([{ agentId: 'a', open: async () => lasting.stream }])
    const reader = merged.getReader()
    const first = await reader.read()
    expect(new TextDecoder().decode(first.value)).toBe(agentFrame('a', '{}'))
    await reader.cancel()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(lasting.cancelled()).toBe(true)
  })
})
