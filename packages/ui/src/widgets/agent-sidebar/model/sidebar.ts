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
  idle?: boolean
}

export type SidebarView = {
  top: number
  limits: Partial<Record<SidebarGroup, number>>
}

export type SidebarGroup = 'waiting' | 'unread' | 'all'

export function groupAgents(rows: readonly SidebarAgent[], searching: boolean) {
  const groups: Record<SidebarGroup, SidebarAgent[]> = { waiting: [], unread: [], all: [] }
  for (const row of rows) {
    const group = searching
      ? 'all'
      : row.awaitingReply
        ? 'waiting'
        : (row.unread ?? 0) > 0
          ? 'unread'
          : 'all'
    groups[group].push(row)
  }
  const labels = {
    waiting: '確認待ち',
    unread: '未読',
    all: groups.waiting.length || groups.unread.length ? 'その他' : 'すべて',
  }
  return (['waiting', 'unread', 'all'] as const)
    .filter((id) => groups[id].length)
    .map((id) => ({ id, label: labels[id], rows: groups[id] }))
}

const rightToLeft = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}]/u
const graphemes = new Intl.Segmenter('ja', { granularity: 'grapheme' })

export function splitName(name: string) {
  const parts = Array.from(graphemes.segment(name), (part) => part.segment)
  if (parts.length <= 8 || rightToLeft.test(name)) return { start: name, end: '' }
  return { start: parts.slice(0, -4).join(''), end: parts.slice(-4).join('') }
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
