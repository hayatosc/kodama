import type { CompletionNotice } from './completion.ts'

export const MAX_NOTIFICATION_SUMMARY_BYTES = 2048
export const MAX_OUTBOX_DETAILS_BYTES = 16 * 1024

export interface AgentNotification extends CompletionNotice {
  seq: number
  createdAt: number
  expiresAt: number
  readAt: number | null
}

export interface NotificationQuery {
  before?: number
  unreadOnly?: boolean
  limit?: number
}

export interface NotificationRead {
  seq: number
}

export interface NotificationItem extends AgentNotification {
  referenceState: 'available' | 'unavailable' | 'expired'
  targetAgentId?: string
  toolName?: string
}

export interface NotificationPage {
  notifications: NotificationItem[]
  nextBefore?: number
}
