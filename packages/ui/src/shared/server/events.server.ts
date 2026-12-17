type AgentStreamSource = {
  agentId: string
  open: () => Promise<ReadableStream<Uint8Array>>
}

type SseFrame = { event: string; data: string }

const HEARTBEAT_MS = 25_000

export async function* sseFrames(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<SseFrame> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  const cancel = () => void reader.cancel().catch(() => undefined)
  signal?.addEventListener('abort', cancel, { once: true })
  let buffer = ''
  let pending = ''
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) return
      let text = pending + decoder.decode(chunk.value, { stream: true })
      pending = text.endsWith('\r') ? '\r' : ''
      if (pending) text = text.slice(0, -1)
      buffer += text.replace(/\r\n?/g, '\n')
      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        boundary = buffer.indexOf('\n\n')
        let event = 'message'
        const data: string[] = []
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
        }
        if (data.length > 0) yield { event, data: data.join('\n') }
      }
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
    await reader.cancel().catch(() => undefined)
  }
}

export function agentFrame(agentId: string, data: string): string {
  return `event: agent\ndata: {"agentId":${JSON.stringify(agentId)},"event":${data}}\n\n`
}

export function mergeAgentEvents(
  sources: readonly AgentStreamSource[],
  options: { heartbeatMs?: number } = {},
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const abort = new AbortController()
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let closed = false
  let demand: ReturnType<typeof Promise.withResolvers<void>> | undefined
  const wake = () => {
    demand?.resolve()
    demand = undefined
  }

  const stop = () => {
    if (closed) return
    closed = true
    clearInterval(heartbeat)
    abort.abort()
    wake()
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const finish = () => {
        if (closed) return
        stop()
        controller.close()
      }
      heartbeat = setInterval(() => {
        if (!closed && (controller.desiredSize ?? 0) > 0)
          controller.enqueue(encoder.encode(': ping\n\n'))
      }, options.heartbeatMs ?? HEARTBEAT_MS)
      if (sources.length === 0) {
        controller.enqueue(encoder.encode(': no agents\n\n'))
        return
      }
      for (const source of sources) {
        void (async () => {
          try {
            const stream = await source.open()
            if (closed) {
              await stream.cancel().catch(() => undefined)
              return
            }
            for await (const frame of sseFrames(stream, abort.signal)) {
              while (!closed && (controller.desiredSize ?? 0) <= 0) {
                demand ??= Promise.withResolvers<void>()
                await demand.promise
              }
              if (closed) return
              controller.enqueue(encoder.encode(agentFrame(source.agentId, frame.data)))
            }
          } catch (error) {
            if (!closed) console.error(`Agent event stream failed (${source.agentId}):`, error)
          } finally {
            finish()
          }
        })()
      }
    },
    pull: wake,
    cancel: stop,
  })
}
