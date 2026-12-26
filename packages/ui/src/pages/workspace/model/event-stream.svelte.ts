import { on } from 'svelte/events'
import { SvelteSet } from 'svelte/reactivity'
import { watch } from '#shared/lib/effects/index.js'
import { parseAgentFrame, reconnectDelay, streamOpenDuration } from './connect.js'
import type { AgentEvent } from '@kodama/agents/protocol'

export function createAgentEventStream(
  getStreamKey: () => string,
  onEvent: (agentId: string, event: AgentEvent) => void,
) {
  const snapshots = new SvelteSet<string>()
  let disconnected = $derived.by(() => {
    void getStreamKey()
    return false
  })
  let recoverStream: (() => void) | undefined

  watch(getStreamKey, (key) => {
    snapshots.clear()
    if (!key) return
    let source: EventSource | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let wait = 0
    const open = () => {
      retry = undefined
      const opened = new EventSource('/api/events')
      const openDuration = streamOpenDuration(opened)
      source = opened
      on(opened, 'agent', (message) => {
        if (!(message instanceof MessageEvent) || typeof message.data !== 'string') return
        const frame = parseAgentFrame(message.data)
        if (source !== opened || !frame) return
        if (frame.event.type === 'snapshot') snapshots.add(frame.agentId)
        onEvent(frame.agentId, frame.event)
      })
      on(opened, 'error', () => {
        opened.close()
        if (source !== opened) return
        source = undefined
        snapshots.clear()
        disconnected = true
        wait = reconnectDelay(wait, openDuration())
        retry = setTimeout(open, wait)
      })
    }
    recoverStream = () => {
      if (!source) return
      source.close()
      snapshots.clear()
      disconnected = true
      open()
    }
    const reconnectNow = () => {
      if (retry === undefined || document.visibilityState === 'hidden') return
      clearTimeout(retry)
      open()
    }
    const stopOnline = on(window, 'online', reconnectNow)
    const stopVisible = on(document, 'visibilitychange', reconnectNow)
    open()
    return () => {
      recoverStream = undefined
      stopOnline()
      stopVisible()
      clearTimeout(retry)
      source?.close()
      source = undefined
    }
  })

  return {
    get disconnected() {
      return disconnected
    },
    hasSnapshot(agentId: string): boolean {
      return snapshots.has(agentId)
    },
    recover(): void {
      recoverStream?.()
    },
  }
}
