import { calendarDaysBetween } from '#shared/lib/dates.js'
import type { CompletionOutcome, NotificationItem } from '@kodama/agents/protocol'

export type ActivitySource = NotificationItem['source'] | 'run'

export type ActivityItem = {
  id: string
  at: string
  source: ActivitySource
  outcome?: CompletionOutcome
  summary: string
  unread?: boolean
  active?: boolean
}

export const ACTIVITY_SOURCE_WORDS: Record<ActivitySource, string> = {
  contact: '依頼',
  schedule: '予約',
  approval: '承認',
  outbox: '通知',
  mcp: 'MCP',
  run: '実行中',
}

export function activityOf(notification: NotificationItem): ActivityItem {
  return {
    id: `n${notification.seq}`,
    at: new Date(notification.createdAt).toISOString(),
    source: notification.source,
    outcome: notification.outcome,
    summary: notification.summary,
    unread: notification.readAt === null,
  }
}

export function formatActivityTime(at: string, now: Date): string {
  const time = new Date(at)
  const days = calendarDaysBetween(time, now)
  if (days === 0) {
    return `${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`
  }
  if (days === 1) return '昨日'
  return `${time.getMonth() + 1}/${time.getDate()}`
}
