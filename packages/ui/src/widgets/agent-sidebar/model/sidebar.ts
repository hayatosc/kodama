import { calendarDaysBetween } from '#shared/lib/dates.js'
import type { AgentLook, RunState } from '#entities/agent/index.js'
import type { AgentSummary } from '@kodama/agents/protocol'

export type SidebarAgent = Pick<AgentSummary, 'agentId' | 'kind' | 'displayName'> & {
  status: RunState
  avatar: AgentLook
  latest: string
  latestAt: string
  unread: number | null
  pinned?: boolean
  awaitingReply?: boolean
}

export type SidebarView = {
  filter: string
  positions: Record<string, { limit: number; top: number }>
}

const graphemes = new Intl.Segmenter('ja', { granularity: 'grapheme' })

export function compactName(name: string): string {
  if (name.length <= 20) return name
  const parts = Array.from(graphemes.segment(name), (part) => part.segment)
  return parts.length <= 20
    ? name
    : parts.slice(0, 8).join('').trimEnd() + '…' + parts.slice(-5).join('')
}

export function sortAgents(agents: readonly SidebarAgent[]): SidebarAgent[] {
  return agents.toSorted(
    (a, b) =>
      Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
      Number(b.status === 'running') - Number(a.status === 'running') ||
      Date.parse(b.latestAt) - Date.parse(a.latestAt),
  )
}

export function formatRelativeTime(at: string, now: Date): string {
  const time = new Date(at)
  const minutes = Math.floor((now.getTime() - time.getTime()) / 60_000)
  if (minutes < 1) return '今'
  if (minutes < 60) return `${minutes}分`
  const days = calendarDaysBetween(time, now)
  if (days === 0) return `${Math.floor(minutes / 60)}時間`
  if (days === 1) return '昨日'
  if (days < 7) return `${days}日`
  if (time.getFullYear() !== now.getFullYear())
    return `${time.getFullYear()}/${time.getMonth() + 1}/${time.getDate()}`
  return `${time.getMonth() + 1}/${time.getDate()}`
}

export function formatUnread(count: number): string {
  return count > 99 ? '99+' : String(count)
}
