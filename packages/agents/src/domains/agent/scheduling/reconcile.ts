import { InboxDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { Harness } from '@earendil-works/pi-durable'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { LocalDb } from '../../object-storage/db.ts'
import { nextNotificationExpiry, retainNotifications } from '../chat/notifications.ts'
import {
  nextScheduleWake,
  pendingOccurrences,
  recordAccepted,
  rekeyOccurrence,
  scheduledRequestId,
  settleOccurrence,
} from '../../object-storage/scheduled-tasks.ts'
import type { ScheduledOccurrence } from '../../object-storage/scheduled-tasks.ts'
import { setAlarm } from '../runtime/alarms.ts'
import { submissionOf, toSubmissionStatus } from '../runtime/views.ts'

async function legacyReceipt(harness: Harness, occurrence: ScheduledOccurrence) {
  if (!occurrence.admissionStarted) return undefined
  return harness.commit(async (tx) => {
    const prior = await tx.submissionByRequest(ROOT_CONVERSATION_ID, occurrence.id)
    if (!prior) return occurrence.state === 'submitted' ? 'unknown' : undefined
    if (prior.type !== 'input') return undefined
    let entry
    if (prior.status === 'queued') {
      const inbox = await tx.doc(InboxDoc, ROOT_CONVERSATION_ID)
      const item = inbox.items.find((item) => item.id === prior.id)
      if (!item) return 'unknown'
      if (item.mode === 'write' || !item.entry) return undefined
      entry = item.entry
    } else {
      if (prior.entry === undefined) return 'unknown'
      entry = await tx.entry(prior.entry)
      if (!entry) return 'unknown'
    }
    const data = entry.data
    if (
      entry.kind !== 'kodama.scheduled-message' ||
      typeof data !== 'object' ||
      data === null ||
      !('taskId' in data) ||
      data.taskId !== occurrence.taskId ||
      !('nominalAt' in data) ||
      data.nominalAt !== occurrence.nominalAt
    )
      return undefined
    return toSubmissionStatus(occurrence.id, prior)
  }, BACKGROUND_CONTEXT)
}

export async function reconcileSchedules(
  local: LocalDb,
  harness: Harness,
  now = Date.now(),
): Promise<void> {
  for (const { occurrence } of pendingOccurrences(local)) {
    const privateId = scheduledRequestId(occurrence.taskId, occurrence.nominalAt)
    const legacy = privateId !== occurrence.id
    const status = legacy
      ? await legacyReceipt(harness, occurrence)
      : await submissionOf(harness, privateId)
    if (status === 'unknown') {
      settleOccurrence(local, occurrence, 'legacy_receipt_unverifiable', now, true)
      continue
    }
    if (!status) {
      if (legacy) rekeyOccurrence(local, occurrence.id, privateId)
      continue
    }
    if (status.status === 'done' || status.status === 'unanswered')
      settleOccurrence(
        local,
        occurrence,
        status.status === 'done' ? 'done' : `unanswered:${status.reason}`,
        now,
      )
    else recordAccepted(local, occurrence.id, status.id, now)
  }
}

export async function rearmScheduling(
  local: LocalDb,
  storage: DurableObjectStorage,
): Promise<void> {
  retainNotifications(local, Date.now())
  const deadlines = [nextScheduleWake(local), nextNotificationExpiry(local)].filter(
    (at): at is number => at !== undefined,
  )
  await setAlarm(storage, 'schedule', deadlines.length ? Math.min(...deadlines) : undefined)
}
