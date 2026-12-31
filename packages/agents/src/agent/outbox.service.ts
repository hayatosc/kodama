import * as v from 'valibot'
import {
  ROOT_CONVERSATION_ID,
  type Harness,
  type ToolExecutionApi,
} from '@earendil-works/pi-durable'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { Context } from '@earendil-works/chord/context'
import type { LocalDb } from './local-db/local.ts'
import {
  dispatchDueOutbox,
  enqueueOutboxNotification,
  nextOutboxWake,
} from './notifications.service.ts'
import { artifactRow } from './local-db/artifacts.repository.ts'
import {
  listDuePendingOutbox,
  hasOutboxReceipt,
  findNotificationBySource,
  type NotificationRow,
} from './local-db/notifications.repository.ts'
import { setAlarm, setAlarmNoLaterThan } from './runtime/alarms.ts'
import { MAX_NOTIFICATION_SUMMARY_BYTES, MAX_OUTBOX_DETAILS_BYTES } from '../contracts.ts'
import type { OutboxCall } from '../tools/outbox.ts'

const encoder = new TextEncoder()

const OutboxCallSchema = v.strictObject({
  summary: v.pipe(
    v.string(),
    v.check((s) => s.trim().length > 0, 'Outbox summary cannot be blank'),
    v.check(
      (s) => encoder.encode(s).byteLength <= MAX_NOTIFICATION_SUMMARY_BYTES,
      'Outbox summary exceeds byte limit',
    ),
  ),
  details: v.optional(
    v.pipe(
      v.string(),
      v.check((s) => s.trim().length > 0, 'Outbox details cannot be blank'),
      v.check(
        (s) => encoder.encode(s).byteLength <= MAX_OUTBOX_DETAILS_BYTES,
        'Outbox details exceed byte limit',
      ),
    ),
  ),
  artifactIds: v.optional(
    v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(128))), v.maxLength(16)),
  ),
  urgency: v.optional(v.picklist(['normal', 'immediate'])),
})

function reportFiles(local: LocalDb, artifactIds: readonly string[]) {
  const now = Date.now()
  return artifactIds.flatMap((id) => {
    const row = artifactRow(local, id)
    return row?.state === 'ready' && row.expiresAt > now
      ? [{ artifactId: id, filename: row.filename }]
      : []
  })
}

function outboxResult(
  local: LocalDb,
  row: NotificationRow | undefined,
  artifactIds = row?.artifactIds,
) {
  const files = reportFiles(local, artifactIds ?? [])
  const missing = artifactIds?.filter((id) => !files.some((file) => file.artifactId === id)) ?? []
  return row
    ? {
        seq: row.seq,
        deliveryState: row.deliveryState,
        deliverAfter: row.deliverAfter ?? row.createdAt,
        ...(files.length > 0 && { files }),
        ...(missing.length > 0 && { unavailableArtifactIds: missing }),
      }
    : { deliveryState: 'expired' }
}

function outboxSource(task: string) {
  return `outbox-${task}`
}

export function outboxReplay(local: LocalDb, task: string) {
  const sourceId = outboxSource(task)
  if (!hasOutboxReceipt(local, sourceId)) return undefined
  const row = findNotificationBySource(local, 'outbox', sourceId)
  return outboxResult(local, row && row.expiresAt > Date.now() ? row : undefined)
}

async function recordDispatch(harness: Harness, rows: NotificationRow[]) {
  if (!rows.length) return
  await harness.commit(
    (tx) =>
      tx.appendEntry(ROOT_CONVERSATION_ID, {
        kind: 'kodama.outbox-dispatched',
        data: { sequences: rows.map((row) => row.seq) },
      }),
    BACKGROUND_CONTEXT,
  )
}

export async function sendAgentOutbox(
  local: LocalDb,
  storage: DurableObjectStorage,
  api: Pick<ToolExecutionApi, 'taskId'>,
  context: Context,
  call: OutboxCall,
  checkAllowed: () => void,
  harness: Harness,
): Promise<string> {
  context.abortSignal?.throwIfAborted()
  checkAllowed()
  const input = v.parse(OutboxCallSchema, call)
  const now = Date.now()
  await setAlarmNoLaterThan(storage, 'outbox', now + 60_000)
  context.abortSignal?.throwIfAborted()
  const enqueue = () =>
    enqueueOutboxNotification(
      local,
      {
        sourceId: outboxSource(String(api.taskId)),
        summary: input.summary,
        ...(input.details === undefined ? {} : { details: input.details }),
        artifactIds: input.artifactIds ?? [],
        urgency: input.urgency ?? 'normal',
      },
      now,
    )
  const row =
    input.urgency === 'immediate'
      ? await storage.transaction(async () => {
          const pending = listDuePendingOutbox(local, Number.MAX_SAFE_INTEGER)
          const replay = hasOutboxReceipt(local, outboxSource(String(api.taskId)))
          const inserted = enqueue()
          if (!replay) await recordDispatch(harness, pending)
          return inserted
        })
      : enqueue()
  await rearmOutbox(local, storage)
  return JSON.stringify(outboxResult(local, row, input.artifactIds ?? []))
}

export async function processOutbox(
  local: LocalDb,
  storage: DurableObjectStorage,
  harness: Harness,
  now = Date.now(),
): Promise<number> {
  const dispatched = await storage.transaction(async () => {
    const rows = listDuePendingOutbox(local, now)
    const count = dispatchDueOutbox(local, now)
    await recordDispatch(harness, rows)
    return count
  })
  await rearmOutbox(local, storage)
  return dispatched
}

export function rearmOutbox(local: LocalDb, storage: DurableObjectStorage): Promise<void> {
  return setAlarm(storage, 'outbox', nextOutboxWake(local))
}
