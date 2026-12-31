import * as v from 'valibot'
import {
  EXTENSION_RETENTION_MS,
  MAX_NOTIFICATION_SUMMARY_BYTES,
  MAX_OUTBOX_DETAILS_BYTES,
} from '../../contracts.ts'
import type { CompletionNotice } from '../../contracts.ts'
import { parseEnum, parseJsonValue } from '../../lib/reylo.ts'
import type { LocalDb } from './local.ts'
import { queries } from './queries/index.ts'

export const OUTBOX_PACING_WINDOW_MS = 60_000

const NOTIFICATION_SOURCES = ['contact', 'schedule', 'mcp', 'outbox', 'approval'] as const
const COMPLETION_OUTCOMES = ['succeeded', 'failed', 'cancelled', 'unanswered'] as const
const DELIVERY_STATES = ['pending', 'dispatched', 'suppressed'] as const
const artifactIdsSchema = v.array(v.string())

export interface NotificationRow {
  seq: number
  source: (typeof NOTIFICATION_SOURCES)[number]
  sourceId: string
  outcome: (typeof COMPLETION_OUTCOMES)[number]
  summary: string
  details: string | null
  artifactIds: string[]
  deliveryState: (typeof DELIVERY_STATES)[number]
  deliverAfter: number | null
  createdAt: number
  expiresAt: number
  readAt: number | null
}

export function parseNotificationRow(row: {
  seq: number
  source: string
  sourceId: string
  outcome: string
  summary: string
  details: string | null
  artifactIdsJson: string
  deliveryState: string
  deliverAfter: number | null
  createdAt: number
  expiresAt: number
  readAt: number | null
}): NotificationRow {
  return {
    seq: row.seq,
    source: parseEnum(NOTIFICATION_SOURCES, row.source, 'notification source'),
    sourceId: row.sourceId,
    outcome: parseEnum(COMPLETION_OUTCOMES, row.outcome, 'notification outcome'),
    summary: row.summary,
    details: row.details,
    artifactIds: v.parse(artifactIdsSchema, parseJsonValue(row.artifactIdsJson)),
    deliveryState: parseEnum(DELIVERY_STATES, row.deliveryState, 'notification deliveryState'),
    deliverAfter: row.deliverAfter,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    readAt: row.readAt,
  }
}

export function insertNotificationRow(
  db: LocalDb,
  notice: CompletionNotice,
  now: number,
): NotificationRow | undefined {
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(now + EXTENSION_RETENTION_MS))
    throw new TypeError('Invalid notification timestamp')
  if (notice.sourceId.length === 0 || notice.sourceId.length > 256)
    throw new TypeError('Invalid notification source ID')
  if (new TextEncoder().encode(notice.summary).byteLength > MAX_NOTIFICATION_SUMMARY_BYTES)
    throw new TypeError('Notification summary exceeds byte limit')
  if (
    notice.details !== undefined &&
    new TextEncoder().encode(notice.details).byteLength > MAX_OUTBOX_DETAILS_BYTES
  )
    throw new TypeError('Notification details exceed byte limit')
  if (
    notice.artifactIds.length > 16 ||
    notice.artifactIds.some((id) => id.length === 0 || id.length > 128)
  )
    throw new TypeError('Invalid notification artifact references')
  const row = queries.insertNotification.runSync(db.sql, {
    source: notice.source,
    sourceId: notice.sourceId,
    outcome: notice.outcome,
    summary: notice.summary,
    details: notice.details ?? null,
    artifactIdsJson: JSON.stringify(notice.artifactIds),
    deliveryState: notice.deliveryState ?? 'dispatched',
    deliverAfter: notice.deliverAfter ?? null,
    createdAt: now,
    expiresAt: now + EXTENSION_RETENTION_MS,
  })
  return row === null ? undefined : parseNotificationRow(row)
}

export function hasOutboxReceipt(db: LocalDb, sourceId: string): boolean {
  return queries.getOutboxReceipt.runSync(db.sql, { sourceId }) !== null
}

export function claimOutboxReceipt(db: LocalDb, sourceId: string): boolean {
  return queries.insertOutboxReceipt.runSync(db.sql, { sourceId }) !== null
}

export function findNotificationBySource(
  db: LocalDb,
  source: NotificationRow['source'],
  sourceId: string,
): NotificationRow | undefined {
  const row = queries.getNotificationBySource.runSync(db.sql, { source, sourceId })
  return row === null ? undefined : parseNotificationRow(row)
}

export function flushPendingOutboxRows(db: LocalDb, deliverAfter: number): void {
  queries.updateFlushPendingOutbox.runSync(db.sql, { deliverAfter })
}

export function latestOutboxNotification(db: LocalDb): NotificationRow | undefined {
  const row = queries.getLatestOutboxNotification.runSync(db.sql)
  return row === null ? undefined : parseNotificationRow(row)
}

export function listDuePendingOutbox(db: LocalDb, now: number): NotificationRow[] {
  return queries.listDuePendingOutbox.runSync(db.sql, { now }).map(parseNotificationRow)
}

export function dispatchSingleOutboxRow(db: LocalDb, seq: number, deliverAfter: number): void {
  queries.updateDispatchSingleOutbox.runSync(db.sql, { deliverAfter, seq })
}

export function dispatchCoalescedOutboxRow(
  db: LocalDb,
  input: {
    seq: number
    summary: string
    details: string | null
    artifactIds: string[]
    deliverAfter: number
  },
): void {
  queries.updateDispatchCoalescedOutbox.runSync(db.sql, {
    summary: input.summary,
    details: input.details,
    artifactIdsJson: JSON.stringify(input.artifactIds),
    deliverAfter: input.deliverAfter,
    seq: input.seq,
  })
}

export function suppressOutboxRows(db: LocalDb, seqs: readonly number[]): void {
  if (seqs.length === 0) return
  queries.updateSuppressOutboxBySeqs.runSync(db.sql, { seqsJson: JSON.stringify(seqs) })
}

export function nextOutboxWake(db: LocalDb): number | undefined {
  return queries.getNextOutboxWake.runSync(db.sql)?.at ?? undefined
}

export function recentOutboxSummaries(
  db: LocalDb,
  limit = 5,
): { seq: number; summary: string; createdAt: number }[] {
  return queries.listRecentOutboxSummaries.runSync(db.sql, { limit }).reverse()
}

export function retainNotifications(db: LocalDb, now: number): void {
  queries.deleteRetainNotifications.runSync(db.sql, { now })
}

export function nextNotificationExpiry(db: LocalDb): number | undefined {
  return queries.getNextNotificationExpiry.runSync(db.sql)?.at
}

export function listNotificationRows(
  db: LocalDb,
  input: { before: number | null; unreadOnly: boolean; now: number; limit: number },
) {
  return queries.listNotifications.runSync(db.sql, {
    before: input.before,
    unreadOnly: input.unreadOnly ? 1 : 0,
    now: input.now,
    limit: input.limit,
  })
}

export function notificationSummary(db: LocalDb, now: number) {
  const { value, pending } = queries.getUnreadNotificationCount.runSync(db.sql, { now })
  return { unread: value, awaitingReply: pending > 0 }
}

export function unreadNotificationCount(db: LocalDb, now: number): number {
  return notificationSummary(db, now).unread
}

export function markAllNotificationsRead(db: LocalDb, now: number): void {
  queries.updateMarkAllNotificationsRead.runSync(db.sql, { now })
}

export function markNotificationRead(db: LocalDb, seq: number, now: number): boolean {
  queries.updateMarkNotificationRead.runSync(db.sql, { now, seq, expiresAfter: now })
  return queries.getLiveNotificationSeq.runSync(db.sql, { seq, now }) !== null
}
