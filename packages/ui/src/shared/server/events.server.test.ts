import { describe, expect, it, vi } from 'vite-plus/test'
import { event } from '#testing/events.js'
import {
  agentFrame,
  mergeAgentEvents,
  mergeEventStreams,
  readSnapshot,
  sseFrames,
  workspaceFrame,
} from './events.server.js'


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

  it('dispatches a CR-terminated frame and discards the unfinished one', async () => {
    const stream = streamOf('event: sample\rdata: one\rdata\rdata: three\r\rdata: unfinished\r')
    expect(await Array.fromAsync(sseFrames(stream))).toEqual([
      { event: 'sample', data: 'one\n\nthree' },
    ])
    expect(stream.locked).toBe(false)
    expect(await Array.fromAsync(sseFrames(streamOf('data: final\r\r')))).toEqual([
      { event: 'message', data: 'final' },
    ])
  })

  it('cancels before reading when the subscriber already disconnected', async () => {
    const upstream = openStream('data: stale\n\n')
    const frames = sseFrames(upstream.stream, AbortSignal.abort())
    try {
      expect((await frames.next()).done).toBe(true)
      expect(upstream.cancelled()).toBe(true)
      expect(upstream.stream.locked).toBe(false)
    } finally {
      await frames.return(undefined)
    }
  })

  it('discards frames left in a chunk after cancellation', async () => {
    const abort = new AbortController()
    const upstream = openStream('data: first\n\ndata: stale\n\n')
    const frames = sseFrames(upstream.stream, abort.signal)
    expect((await frames.next()).value).toEqual({ event: 'message', data: 'first' })
    abort.abort()
    expect((await frames.next()).done).toBe(true)
    expect(upstream.stream.locked).toBe(false)
  })
})

describe('mergeAgentEvents', () => {
  it('preserves multiline JSON as one browser event', async () => {
    const merged = mergeAgentEvents([
      { agentId: 'a', open: async () => streamOf('data: {"type":\ndata: "turn_end"}\n\n') },
    ])
    const frames = await Array.fromAsync(sseFrames(merged))
    expect(frames.map((frame) => JSON.parse(frame.data))).toEqual([
      { agentId: 'a', event: { type: 'turn_end' } },
    ])
  })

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
describe('workspace frames', () => {
  it('emits discriminated workspace frames alongside agent frames and an initial list', async () => {
    const list = JSON.stringify({ type: 'list', workspaces: [] })
    const summary = JSON.stringify({
      type: 'summary',
      workspaceId: 'ws-1',
      workspace: { workspaceId: 'ws-1' },
    })
    const merged = mergeEventStreams(
      [
        {
          label: 'a',
          logPrefix: 'Agent event stream failed',
          open: async () => streamOf('event: snapshot\ndata: {"type":"snapshot"}\n\n'),
          encode: (frame) => agentFrame('a', frame.data),
        },
        {
          label: 'ws-1',
          logPrefix: 'Workspace event stream failed',
          open: async () => streamOf(`event: workspace\ndata: ${summary}\n\n`),
          encode: (frame) => workspaceFrame(frame.data),
        },
      ],
      { heartbeatMs: 60_000, initialFrames: [workspaceFrame(list)] },
    )
    const frames = await Array.fromAsync(sseFrames(merged))
    expect(frames.map((frame) => [frame.event, JSON.parse(frame.data)])).toEqual([
      ['workspace', { type: 'list', workspaces: [] }],
      ['agent', { agentId: 'a', event: { type: 'snapshot' } }],
      ['workspace', { type: 'summary', workspaceId: 'ws-1', workspace: { workspaceId: 'ws-1' } }],
    ])
  })

  it('keeps workspace JSON multiline data in one frame', async () => {
    const data = '{"type":"message",\n"workspaceId":"ws-1"}'
    const frame = workspaceFrame(data)
    const frames = await Array.fromAsync(sseFrames(streamOf(frame)))
    expect(frames).toEqual([{ event: 'workspace', data }])
  })
})

describe('readSnapshot', () => {
  it('returns the snapshot and closes the stream behind it', async () => {
    const snapshot = event.snapshot([])
    const source = openStream(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`)
    expect(await readSnapshot(source.stream)).toEqual(snapshot)
    expect(source.cancelled()).toBe(true)
  })

  it('fails when the stream ends without one', async () => {
    await expect(readSnapshot(streamOf(': no agents\n\n'))).rejects.toThrow('before its snapshot')
  })
})
