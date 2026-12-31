import { SvelteSet } from 'svelte/reactivity'
import { watch } from '#shared/lib/effects/index.js'
import { parseAgentFrame, parseWorkspaceFrame, streamKeyFor } from './connect.js'
import { keepStreamOpen } from './stream-connection.js'
import type { AgentEvent, WorkspaceStreamEvent } from '@kodama/agents/protocol'

export function createAgentEventStream(
  getStreamKey: () => string,
  onEvent: (agentId: string, event: AgentEvent) => void,
  options: {
    getWorkspaceId?: () => string | undefined
    onWorkspaceEvent?: (event: WorkspaceStreamEvent) => void
  } = {},
) {
  const snapshots = new SvelteSet<string>()
  let disconnected = $derived.by(() => {
    void getStreamKey()
    void options.getWorkspaceId?.()
    return false
  })
  let connection: ReturnType<typeof keepStreamOpen> | undefined

  watch(
    () => {
      const agentKey = getStreamKey()
      const workspaceId = options.getWorkspaceId?.()
      return streamKeyFor(agentKey, workspaceId, options.onWorkspaceEvent !== undefined)
    },
    (key) => {
      snapshots.clear()
      if (!key) return
      const workspaceId = options.getWorkspaceId?.()
      const opened = keepStreamOpen(
        workspaceId === undefined
          ? '/api/events'
          : `/api/events?workspaceId=${encodeURIComponent(workspaceId)}`,
        {
          onmessage(type, data) {
            if (type === 'agent') {
              const frame = parseAgentFrame(data)
              if (!frame) return
              if (frame.event.type === 'snapshot') snapshots.add(frame.agentId)
              onEvent(frame.agentId, frame.event)
              return
            }
            const event = parseWorkspaceFrame(data)
            if (!event) return
            if (event.type === 'snapshot') snapshots.add(event.workspaceId)
            options.onWorkspaceEvent?.(event)
          },
          ondrop: () => snapshots.clear(),
          oncut: () => {
            disconnected = true
          },
        },
      )
      connection = opened
      return () => {
        connection = undefined
        opened.close()
      }
    },
  )

  return {
    get disconnected() {
      return disconnected
    },
    hasSnapshot(agentId: string): boolean {
      return snapshots.has(agentId)
    },
    recover(): void {
      connection?.recover()
    },
    /** Connects anew at once, even between two attempts. */
    reopen(): void {
      connection?.reopen()
    },
  }
}
