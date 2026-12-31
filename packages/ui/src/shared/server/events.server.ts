import { isAgentEvent, sseFrames } from '@kodama/agents/events'
import type { AgentEvent } from '@kodama/agents/protocol'

export { sseFrames }

type AgentStreamSource = {
  agentId: string
  open: () => Promise<ReadableStream<Uint8Array>>
}

type SseFrame = { event: string; data: string }

export interface ServerEventSource {
  label: string
  logPrefix: string
  open: () => Promise<ReadableStream<Uint8Array>>
  encode: (frame: SseFrame) => string
}

const HEARTBEAT_MS = 25_000

export function agentFrame(agentId: string, data: string): string {
  return `event: agent\ndata: {"agentId":${JSON.stringify(agentId)},"event":${data.replaceAll('\n', '\ndata: ')}}\n\n`
}

export function workspaceFrame(data: string): string {
  return `event: workspace\ndata: ${data.replaceAll('\n', '\ndata: ')}\n\n`
}

export async function readSnapshot(
  stream: ReadableStream<Uint8Array>,
): Promise<Extract<AgentEvent, { type: 'snapshot' }>> {
  for await (const frame of sseFrames(stream)) {
    const event: unknown = JSON.parse(frame.data)
    if (isAgentEvent(event) && event.type === 'snapshot') return event
  }
  throw new Error('Agent event stream ended before its snapshot')
}

export function mergeEventStreams(
  sources: readonly ServerEventSource[],
  options: { heartbeatMs?: number; initialFrames?: readonly string[] } = {},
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
          controller.enqueue(encoder.encode('event: ping\ndata: 1\n\n'))
      }, options.heartbeatMs ?? HEARTBEAT_MS)
      for (const frame of options.initialFrames ?? []) controller.enqueue(encoder.encode(frame))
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
              controller.enqueue(encoder.encode(source.encode(frame)))
            }
          } catch (error) {
            if (!closed) console.error(`${source.logPrefix} (${source.label}):`, error)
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

export function mergeAgentEvents(
  sources: readonly AgentStreamSource[],
  options: { heartbeatMs?: number; initialFrames?: readonly string[] } = {},
): ReadableStream<Uint8Array> {
  return mergeEventStreams(
    sources.map((source) => ({
      label: source.agentId,
      logPrefix: 'Agent event stream failed',
      open: source.open,
      encode: (frame) => agentFrame(source.agentId, frame.data),
    })),
    options,
  )
}
