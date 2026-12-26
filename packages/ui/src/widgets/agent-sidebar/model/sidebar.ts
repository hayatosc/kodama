import { calendarDaysBetween } from '#shared/lib/dates.js'
import type { AgentLook, RunState } from '#entities/agent/index.js'
import type { AgentSummary, WorkspaceMemberView } from '@kodama/agents/protocol'

export type SidebarAgent = Pick<AgentSummary, 'agentId' | 'kind' | 'displayName' | 'slug'> & {
  status: RunState
  avatar: AgentLook
  latest: string
  latestAt: string
  unread: number | null
  pinned?: boolean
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
  return `${time.getMonth() + 1}/${time.getDate()}`
}

export function formatUnread(count: number): string {
  return count > 99 ? '99+' : String(count)
}

export type SidebarWorkspace = {
  workspaceId: string
  name: string
  status: 'active' | 'archived'
  unread: number
  working: boolean
  updatedAt: string
  members: readonly WorkspaceMemberView[]
  pinned?: boolean
}

export function sortWorkspaces(workspaces: readonly SidebarWorkspace[]): SidebarWorkspace[] {
  return workspaces.toSorted(
    (a, b) =>
      Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
      Number(b.working) - Number(a.working) ||
      Number(b.status === 'active') - Number(a.status === 'active') ||
      Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
  )
}
