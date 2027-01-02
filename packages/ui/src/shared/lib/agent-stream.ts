import { isAgentEvent, isWorkspaceStreamEvent } from '@kodama/agents/events'
import { on } from 'svelte/events'
import type { AgentEvent, WorkspaceStreamEvent } from '@kodama/agents/protocol'

type AgentFrame = { agentId: string; event: AgentEvent }

export function parseAgentFrame(data: string): AgentFrame | undefined {
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch {
    return undefined
  }
  if (typeof value !== 'object' || value === null) return undefined
  if (!('agentId' in value) || typeof value.agentId !== 'string') return undefined
  if (!('event' in value) || !isAgentEvent(value.event)) return undefined
  return { agentId: value.agentId, event: value.event }
}

export function streamOpenDuration(
  source: EventTarget,
  now = () => performance.now(),
): () => number {
  let openedAt: number | undefined
  on(source, 'open', () => {
    openedAt = now()
  })
  return () => (openedAt === undefined ? 0 : now() - openedAt)
}

const RECONNECT_MIN_MS = 1_000
export const RECONNECT_MAX_MS = 30_000
export const HEALTHY_STREAM_MS = 10_000

export function reconnectDelay(previousMs: number, openMs: number): number {
  if (openMs >= HEALTHY_STREAM_MS) return RECONNECT_MIN_MS
  return Math.min(Math.max(previousMs * 2, RECONNECT_MIN_MS), RECONNECT_MAX_MS)
}

export function parseWorkspaceFrame(data: string): WorkspaceStreamEvent | undefined {
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch {
    return undefined
  }
  return isWorkspaceStreamEvent(value) ? value : undefined
}

export function streamKeyFor(
  agentKey: string,
  workspaceId: string | undefined,
  hasWorkspaceHandler: boolean,
): string {
  if (!agentKey && workspaceId === undefined && !hasWorkspaceHandler) return ''
  return `${agentKey}|ws:${workspaceId ?? ''}`
}
