import { parseEnum, parseJsonValue } from '../../../shared/reylo.ts'
import { uuidv7 } from '../../../shared/uuid.ts'
import type { InboxEventSource, SessionMode } from '../../../protocol.ts'
import type { LocalDb } from './db.ts'
import { queries } from './queries/index.ts'

const INBOX_BATCH_LIMIT = 10
const INBOX_RETRY_DELAY_MS = 10_000
const INBOX_MAX_ATTEMPTS = 5
export const INBOX_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

const INBOX_SOURCES = ['user', 'webhook', 'schedule', 'peer', 'mcp', 'approval'] as const
const SESSION_MODES = ['resume', 'new'] as const
const WHEN_BUSY_MODES = ['followUp', 'steer', 'interrupt'] as const
const INBOX_STATES = ['queued', 'admitted', 'settled', 'failed'] as const

interface InboxEventRow {
  id: string
  requestId: string
  source: InboxEventSource
  sessionMode: SessionMode
  whenBusy: (typeof WHEN_BUSY_MODES)[number]
  payloadJson: string
  state: (typeof INBOX_STATES)[number]
  batchRequestId: string | null
  submissionId: number | null
  attempts: number
  nextRetryAt: number
  createdAt: number
  settledAt: number | null
}

function parseInboxEventRow(row: {
  id: string
  requestId: string
  source: string
  sessionMode: string
  whenBusy: string
  payloadJson: string
  state: string
  batchRequestId: string | null
  submissionId: number | null
  attempts: number
  nextRetryAt: number
  createdAt: number
  settledAt: number | null
}): InboxEventRow {
  return {
    ...row,
    source: parseEnum(INBOX_SOURCES, row.source, 'inbox source'),
    sessionMode: parseEnum(SESSION_MODES, row.sessionMode, 'inbox sessionMode'),
    whenBusy: parseEnum(WHEN_BUSY_MODES, row.whenBusy, 'inbox whenBusy'),
    state: parseEnum(INBOX_STATES, row.state, 'inbox state'),
  }
}

interface InboxPayload {
  inputs?: string
  content: string
  label?: string
  workThread?: boolean
}

export interface CoalescedInboxBatch {
  batch: InboxEventRow[]
  sessionMode: SessionMode
  whenBusy: 'followUp' | 'steer' | 'interrupt'
  requestId: string
  content: string
  primarySource: InboxEventSource
}

function parseInboxPayload(payloadJson: string): InboxPayload {
  try {
    const parsed = parseJsonValue(payloadJson)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'content' in parsed &&
      typeof parsed.content === 'string'
    ) {
      return {
        content: parsed.content,
        ...('inputs' in parsed && typeof parsed.inputs === 'string'
          ? { inputs: parsed.inputs }
          : {}),
        ...('label' in parsed && typeof parsed.label === 'string' ? { label: parsed.label } : {}),
      }
    }
  } catch {}
  return { content: payloadJson }
}

export function enqueueInboxEventInTx(
  tx: LocalDb,
  input: InboxPayload & {
    requestId: string
    source: InboxEventSource
    sessionMode: SessionMode
    whenBusy: 'followUp' | 'steer' | 'interrupt'
    workThread?: boolean
  },
  now: number,
): { row: InboxEventRow; deduplicated: boolean } {
  const existing = queries.getInboxByRequestId.runSync(tx.sql, { requestId: input.requestId })
  if (existing !== null) return { row: parseInboxEventRow(existing), deduplicated: true }
  const payload: InboxPayload = {
    ...(input.inputs && { inputs: input.inputs }),
    content: input.content,
    ...(input.label === undefined ? {} : { label: input.label }),
    ...(input.workThread === true ? { workThread: true } : {}),
  }
  const inserted = queries.insertInboxEvent.runSync(tx.sql, {
    id: uuidv7(),
    requestId: input.requestId,
    source: input.source,
    sessionMode: input.sessionMode,
    whenBusy: input.whenBusy,
    payloadJson: JSON.stringify(payload),
    nextRetryAt: now,
    createdAt: now,
  })
  if (input.source === 'approval' && input.inputs)
    queries.alignApprovalInbox.runSync(tx.sql, { inputs: input.inputs, now })
  return { row: parseInboxEventRow(inserted), deduplicated: false }
}

export function enqueueInboxEvent(
  db: LocalDb,
  input: {
    requestId: string
    source: InboxEventSource
    sessionMode: SessionMode
    whenBusy: 'followUp' | 'steer' | 'interrupt'
    content: string
    label?: string
  },
  now: number,
): { row: InboxEventRow; deduplicated: boolean } {
  return db.transactionSync(() => enqueueInboxEventInTx(db, input, now))
}

export function inboxEventByRequest(db: LocalDb, requestId: string): InboxEventRow | undefined {
  const row = queries.getInboxByRequestId.runSync(db.sql, { requestId })
  return row === null ? undefined : parseInboxEventRow(row)
}

export function inboxReceiptKey(row: InboxEventRow | undefined): string | undefined {
  if (!row?.batchRequestId || row.state === 'failed') return undefined
  if (row.submissionId !== null || row.batchRequestId.startsWith('inbox:'))
    return row.batchRequestId
  return undefined
}

export function pendingInboxEvents(db: LocalDb, now: number): InboxEventRow[] {
  return queries.listPendingInboxEvents
    .runSync(db.sql, { now, limit: INBOX_BATCH_LIMIT })
    .map(parseInboxEventRow)
}

function buildCoalescedBatch(
  batch: InboxEventRow[],
  batchRequestId?: string,
): CoalescedInboxBatch | undefined {
  const first = batch[0]
  if (!first) return undefined
  const rank = (mode: InboxEventRow['whenBusy']) =>
    mode === 'interrupt' ? 2 : mode === 'steer' ? 1 : 0
  let whenBusy = first.whenBusy
  for (const row of batch) {
    if (rank(row.whenBusy) > rank(whenBusy)) whenBusy = row.whenBusy
  }
  const requestId = batchRequestId ?? `inbox:${first.id}`
  if (batch.length === 1) {
    const payload = parseInboxPayload(first.payloadJson)
    const prefix =
      first.source === 'user'
        ? ''
        : `[Event source=${first.source}${payload.label ? ` (${payload.label})` : ''}]\n`
    return {
      batch,
      sessionMode: first.sessionMode,
      whenBusy,
      requestId,
      content: `${prefix}${payload.content}`,
      primarySource: first.source,
    }
  }
  const lines = batch.map((row, index) => {
    const payload = parseInboxPayload(row.payloadJson)
    return `--- Event ${index + 1}/${batch.length} (source=${row.source}${payload.label ? `, label=${payload.label}` : ''}, id=${row.requestId}) ---\n${payload.content}`
  })
  return {
    batch,
    sessionMode: first.sessionMode,
    whenBusy,
    requestId,
    content: `[Coalesced ${batch.length} queued events]\n${lines.join('\n')}`,
    primarySource: first.source,
  }
}

export function coalesceInboxBatch(
  rows: readonly InboxEventRow[],
): CoalescedInboxBatch | undefined {
  const first = rows[0]
  if (!first) return undefined
  const batch: InboxEventRow[] = [first]
  if (first.source === 'approval') {
    const { inputs } = parseInboxPayload(first.payloadJson)
    if (inputs) {
      for (const row of rows.slice(1)) {
        if (
          row.source === 'approval' &&
          row.sessionMode === first.sessionMode &&
          parseInboxPayload(row.payloadJson).inputs === inputs
        )
          batch.push(row)
      }
    }
    return buildCoalescedBatch(batch)
  }
  for (const row of rows.slice(1)) {
    if (row.sessionMode !== first.sessionMode || row.source !== first.source) break
    batch.push(row)
  }
  return buildCoalescedBatch(batch)
}

export function reservedInboxBatch(db: LocalDb): CoalescedInboxBatch | undefined {
  const marker = queries.getReservedInboxMarker.runSync(db.sql)?.batchRequestId
  if (!marker) return undefined
  const rows = queries.listReservedInboxRows
    .runSync(db.sql, { batchRequestId: marker })
    .map(parseInboxEventRow)
  return buildCoalescedBatch(rows, marker)
}

export function reserveInboxBatch(db: LocalDb, batch: CoalescedInboxBatch): void {
  queries.updateReserveInboxBatch.runSync(db.sql, {
    batchRequestId: batch.requestId,
    idsJson: JSON.stringify(batch.batch.map((row) => row.id)),
  })
}

export function deferInboxBatch(db: LocalDb, ids: readonly string[], nextRetryAt: number): void {
  if (ids.length === 0) return
  queries.updateDeferInboxBatch.runSync(db.sql, { idsJson: JSON.stringify(ids), nextRetryAt })
}

export function markInboxAdmitted(
  db: LocalDb,
  ids: readonly string[],
  submissionId: number,
  now: number,
): void {
  if (ids.length === 0) return
  queries.updateMarkInboxAdmitted.runSync(db.sql, {
    submissionId,
    settledAt: now,
    idsJson: JSON.stringify(ids),
  })
}

export function settleInboxEvents(db: LocalDb, ids: readonly string[], now: number): void {
  if (ids.length === 0) return
  queries.updateSettleInboxEvents.runSync(db.sql, { settledAt: now, idsJson: JSON.stringify(ids) })
}

export function failInboxEvent(
  db: LocalDb,
  row: InboxEventRow,
  now: number,
  uncertain: boolean,
): void {
  queries.updateFailInboxEvent.runSync(db.sql, {
    attempts: row.attempts + 1,
    uncertain: uncertain ? 1 : 0,
    settledAt: now,
    id: row.id,
  })
}

export function retryInboxBatch(db: LocalDb, rows: readonly InboxEventRow[], now: number): void {
  db.transactionSync(() => {
    for (const row of rows) {
      const nextAttempts = row.attempts + 1
      if (nextAttempts >= INBOX_MAX_ATTEMPTS) {
        failInboxEvent(db, row, now, false)
      } else {
        queries.updateRetryInboxEvent.runSync(db.sql, {
          attempts: nextAttempts,
          nextRetryAt: now + INBOX_RETRY_DELAY_MS * 2 ** row.attempts,
          id: row.id,
        })
      }
    }
    const first = rows[0]
    if (first?.source === 'approval') {
      const { inputs } = parseInboxPayload(first.payloadJson)
      if (inputs) queries.alignApprovalInbox.runSync(db.sql, { inputs, now })
    }
  })
}

export function nextQueuedInboxWake(db: LocalDb): number | undefined {
  return queries.getNextQueuedInbox.runSync(db.sql)?.at
}

export function nextInboxWake(db: LocalDb): number | undefined {
  const nextQueued = queries.getNextQueuedInbox.runSync(db.sql)?.at
  const nextSettled = queries.getNextSettledInbox.runSync(db.sql)?.at
  const cleanupAt =
    nextSettled !== null && nextSettled !== undefined ? nextSettled + INBOX_RETENTION_MS : undefined
  if (nextQueued === undefined) return cleanupAt
  if (cleanupAt === undefined) return nextQueued
  return Math.min(nextQueued, cleanupAt)
}

export function retainInbox(db: LocalDb, now: number): void {
  queries.deleteRetainInbox.runSync(db.sql, { before: now - INBOX_RETENTION_MS })
}
