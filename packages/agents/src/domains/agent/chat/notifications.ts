import { EXTENSION_RETENTION_MS } from '../../../protocol/maintenance.ts'
import {
  MAX_NOTIFICATION_SUMMARY_BYTES,
  MAX_OUTBOX_DETAILS_BYTES,
} from '../../../protocol/notifications.ts'
import type { CompletionNotice } from '../../../protocol/completion.ts'
import type { NotificationPage } from '../../../protocol/notifications.ts'
import { parseInput } from '../../../protocol/validation/common.ts'
import { NotificationQuerySchema } from '../../../protocol/validation/notifications.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import {
  OUTBOX_PACING_WINDOW_MS,
  claimOutboxReceipt,
  dispatchCoalescedOutboxRow,
  dispatchSingleOutboxRow,
  findNotificationBySource,
  flushPendingOutboxRows,
  insertNotificationRow,
  latestOutboxNotification,
  listDuePendingOutbox,
  listNotificationRows,
  markAllNotificationsRead,
  markNotificationRead,
  nextNotificationExpiry,
  nextOutboxWake,
  parseNotificationRow,
  recentOutboxSummaries,
  retainNotifications,
  suppressOutboxRows,
  unreadNotificationCount,
} from '../../object-storage/notifications.ts'
import type { NotificationRow } from '../../object-storage/notifications.ts'

export {
  OUTBOX_PACING_WINDOW_MS,
  markAllNotificationsRead,
  nextNotificationExpiry,
  nextOutboxWake,
  recentOutboxSummaries,
  retainNotifications,
  unreadNotificationCount,
}
export type { NotificationRow }

function truncateUtf8(text: string, maxBytes: number): string {
  const encoder = new TextEncoder()
  if (encoder.encode(text).byteLength <= maxBytes) return text
  const ellipsis = '…'
  const limit = maxBytes - encoder.encode(ellipsis).byteLength
  let out = ''
  let used = 0
  for (const char of text) {
    const size = encoder.encode(char).byteLength
    if (used + size > limit) break
    out += char
    used += size
  }
  return out + ellipsis
}

export function recordNotification(
  db: LocalDb,
  notice: CompletionNotice,
  now: number,
): NotificationRow | undefined {
  return insertNotificationRow(db, notice, now)
}

export function enqueueOutboxNotification(
  db: LocalDb,
  input: {
    sourceId: string
    summary: string
    details?: string
    artifactIds: string[]
    urgency: 'normal' | 'immediate'
  },
  now: number,
): NotificationRow | undefined {
  return db.transactionSync(() => {
    if (!claimOutboxReceipt(db, input.sourceId)) {
      const existing = findNotificationBySource(db, 'outbox', input.sourceId)
      return existing !== undefined && existing.expiresAt > now ? existing : undefined
    }

    if (input.urgency === 'immediate') {
      const inserted = insertNotificationRow(
        db,
        {
          source: 'outbox',
          sourceId: input.sourceId,
          outcome: 'succeeded',
          summary: input.summary,
          ...(input.details === undefined ? {} : { details: input.details }),
          artifactIds: input.artifactIds,
          deliveryState: 'dispatched',
          deliverAfter: now,
        },
        now,
      )
      flushPendingOutboxRows(db, now)
      return inserted
    }

    const latest = latestOutboxNotification(db)
    const latestDispatchedAt = latest?.deliverAfter ?? latest?.createdAt
    const inCooldown =
      latest !== undefined &&
      (latest.deliveryState === 'pending' ||
        (latestDispatchedAt !== undefined && latestDispatchedAt > now - OUTBOX_PACING_WINDOW_MS))
    const deliverAfter = inCooldown
      ? latest.deliveryState === 'pending' && latest.deliverAfter !== null
        ? latest.deliverAfter
        : (latestDispatchedAt ?? now) + OUTBOX_PACING_WINDOW_MS
      : now

    return insertNotificationRow(
      db,
      {
        source: 'outbox',
        sourceId: input.sourceId,
        outcome: 'succeeded',
        summary: input.summary,
        ...(input.details === undefined ? {} : { details: input.details }),
        artifactIds: input.artifactIds,
        deliveryState: inCooldown ? 'pending' : 'dispatched',
        deliverAfter,
      },
      now,
    )
  })
}

export function dispatchDueOutbox(db: LocalDb, now: number): number {
  return db.transactionSync(() => {
    const due = listDuePendingOutbox(db, now)
    if (due.length === 0) return 0
    if (due.length === 1) {
      const only = due[0]
      if (!only) return 0
      dispatchSingleOutboxRow(db, only.seq, now)
      return 1
    }
    const target = due.at(-1)
    if (!target) return 0
    const combinedSummary = truncateUtf8(
      due.map((row) => row.summary).join('\n• '),
      MAX_NOTIFICATION_SUMMARY_BYTES,
    )
    const detailParts = due
      .map((row) => row.details)
      .filter((value): value is string => typeof value === 'string' && value.length > 0)
    const combinedDetails = detailParts.length
      ? truncateUtf8(detailParts.join('\n\n---\n\n'), MAX_OUTBOX_DETAILS_BYTES)
      : null
    const artifactIds = Array.from(new Set(due.flatMap((row) => row.artifactIds))).slice(0, 16)
    dispatchCoalescedOutboxRow(db, {
      seq: target.seq,
      summary: combinedSummary,
      details: combinedDetails,
      artifactIds,
      deliverAfter: now,
    })
    suppressOutboxRows(
      db,
      due.slice(0, -1).map((row) => row.seq),
    )
    return due.length
  })
}

export function listNotifications(db: LocalDb, query: unknown, now: number): NotificationPage {
  const input = parseInput(NotificationQuerySchema, query)
  retainNotifications(db, now)
  const rows = listNotificationRows(db, {
    before: input.before ?? null,
    unreadOnly: input.unreadOnly,
    now,
    limit: input.limit + 1,
  })
  const page = rows.slice(0, input.limit)
  const last = page.at(-1)
  return {
    notifications: page.map((row) => {
      const notification = parseNotificationRow(row)
      const selfContained =
        notification.source === 'mcp' ||
        notification.source === 'outbox' ||
        notification.source === 'approval'
      const expiresAt =
        notification.source === 'schedule'
          ? row.scheduleSettledAt === null
            ? undefined
            : row.scheduleSettledAt + EXTENSION_RETENTION_MS
          : selfContained
            ? notification.expiresAt
            : (row.contactExpiresAt ?? undefined)
      const exists =
        selfContained ||
        (notification.source === 'schedule' ? row.scheduleId !== null : row.contactId !== null)
      const available =
        selfContained ||
        (notification.source === 'schedule' ? row.scheduleSettledAt !== null : row.hasContactResult)
      const { details, deliverAfter, ...base } = notification
      return {
        ...base,
        ...(row.targetAgentId === null ? {} : { targetAgentId: row.targetAgentId }),
        ...(row.toolName === null ? {} : { toolName: row.toolName }),
        ...(details === null ? {} : { details }),
        ...(deliverAfter === null ? {} : { deliverAfter }),
        referenceState:
          !exists || (expiresAt != null && expiresAt <= now)
            ? 'expired'
            : available
              ? 'available'
              : 'unavailable',
      }
    }),
    ...(rows.length > input.limit && last ? { nextBefore: last.seq } : {}),
  }
}

export function readNotification(db: LocalDb, seq: number, now: number): boolean {
  retainNotifications(db, now)
  return markNotificationRead(db, seq, now)
}
