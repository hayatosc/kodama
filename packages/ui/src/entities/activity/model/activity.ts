/**
 * What an agent did while nobody was watching, as the activity feed lists it: its notifications
 * (`AgentService.notifications`) and the run in progress, and how the feed writes each time.
 *
 * @module
 */

import { calendarDaysBetween } from '#shared/lib/dates.js'
import type { CompletionOutcome, NotificationItem } from '@kodama/agents/protocol'

/** Where an event came from: a notification's source, or `run` for the work in progress. */
export type ActivitySource = NotificationItem['source'] | 'run'

/** One event in the feed. */
export type ActivityItem = {
  /** Unique within the feed. */
  id: string
  /** When it happened, as an ISO-8601 time. */
  at: string
  source: ActivitySource
  /** How finished work ended; absent while it is still in progress. */
  outcome?: CompletionOutcome
  /** One line about the event, such as the notification's summary. */
  summary: string
  /** Not read yet: the summary is bold. */
  unread?: boolean
  /** Still in progress: its node is the running dot. */
  active?: boolean
}

/** The words for where an event came from, read before its summary. */
export const ACTIVITY_SOURCE_WORDS: Record<ActivitySource, string> = {
  contact: '依頼',
  schedule: '予約',
  approval: '承認',
  outbox: '通知',
  mcp: 'MCP',
  run: '実行中',
}

/** A notification as one feed event. */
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

/**
 * An event's time as the feed writes it: `09:00` today, 「昨日」 yesterday, and `10/28` before
 * that, in the device's time zone.
 */
export function formatActivityTime(at: string, now: Date): string {
  const time = new Date(at)
  const days = calendarDaysBetween(time, now)
  if (days === 0) {
    return `${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`
  }
  if (days === 1) return '昨日'
  return `${time.getMonth() + 1}/${time.getDate()}`
}
