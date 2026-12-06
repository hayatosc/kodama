/**
 * Alarm-driven event inbox dispatcher: drains queued events, coalesces bursts, isolates
 * `sessionMode: 'new'` sessions via `root.reset()` when idle, and handles `whenBusy: 'interrupt'`.
 *
 * @see docs/agents.md — Event inbox
 * @module
 */
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { InboxDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { Harness, SubmissionDraft, Tx } from '@earendil-works/pi-durable'
import type { InboxEventSource } from '../protocol.ts'
import type { CoalescedInboxBatch } from './local-db/inbox.repository.ts'
import type { LocalDb } from './local-db/local.ts'
import {
  clearInboxBatchReservation,
  coalesceInboxBatch,
  markInboxAdmitted,
  nextInboxWake,
  pendingInboxEvents,
  reserveInboxBatch,
  reservedInboxBatch,
  retainInbox,
  retryInboxBatch,
  settleInboxEvents,
} from './local-db/inbox.repository.ts'
import { setAlarm, setAlarmNoLaterThan } from './runtime/alarms.ts'
import { submissionOf } from './runtime/views.ts'

const BUSY_FOR_NEW_SESSION_MESSAGE = 'session_busy_for_new'

/** Construct the sentinel error thrown inside atomic admission when `sessionMode: 'new'` finds Pi busy. */
export function busyForNewSessionError(): Error {
  return new Error(BUSY_FOR_NEW_SESSION_MESSAGE)
}

/** Whether an error indicates `sessionMode: 'new'` deferred because Pi was not idle. */
export function isBusyForNewSessionError(error: unknown): boolean {
  return error instanceof Error && error.message === BUSY_FOR_NEW_SESSION_MESSAGE
}

/** Options controlling atomic preemption and session isolation inside `Agent.admit`. */
export interface AdmitOptions {
  interrupt?: boolean
  sessionMode?: 'resume' | 'new'
}

/** Arm the `inbox` alarm before admitting work so a crash before dispatch still recovers. */
export function armInbox(storage: DurableObjectStorage): Promise<void> {
  return setAlarmNoLaterThan(storage, 'inbox', Date.now() + 60_000)
}

/** Align the `inbox` alarm purpose with the earliest retry or retention deadline. */
export async function rearmInbox(local: LocalDb, storage: DurableObjectStorage): Promise<void> {
  retainInbox(local, Date.now())
  await setAlarm(storage, 'inbox', nextInboxWake(local))
}

function permanentInboxRefusal(error: unknown): boolean {
  return (
    error instanceof Error &&
    /^(agent_restricted|agent_unavailable:|Unknown agent:|credential_unavailable:.*(?:needs_reauth|no credential|not registered|missing|not granted|revoked|disabled))/.test(
      error.message,
    )
  )
}

async function recoverLegacyReceipt(tx: Tx, held: CoalescedInboxBatch): Promise<boolean> {
  const prior = await tx.submissionByRequest(ROOT_CONVERSATION_ID, held.requestId)
  if (prior?.type !== 'input') return false
  if (prior.status === 'queued') {
    const inbox = await tx.doc(InboxDoc, ROOT_CONVERSATION_ID)
    const item = inbox.items.find((candidate) => candidate.id === prior.id)
    return item?.mode !== 'write' && item?.content === held.content
  }
  // An aborted or pruned input may have no remaining text. Its persisted reservation is then
  // the only evidence of membership; do not duplicate a possibly completed external action.
  const entry = prior.entry === undefined ? undefined : await tx.entry(prior.entry)
  if (!entry) return true
  const message = entry.model?.[0]
  return message?.role === 'user' && message.content === held.content
}

async function nextInboxBatch(local: LocalDb, harness: Harness, now: number) {
  retainInbox(local, now)
  const held = reservedInboxBatch(local)
  if (held && (held.batch.length === 1 || held.requestId !== held.batch[0]?.requestId)) return held
  const due = held?.batch ?? pendingInboxEvents(local, now)
  if (due.length === 0) return undefined
  const checked = await harness.commit(async (tx) => {
    if (held && (await recoverLegacyReceipt(tx, held))) return undefined
    const rows = []
    for (const row of due) {
      const prior = await tx.submissionByRequest(ROOT_CONVERSATION_ID, row.requestId)
      rows.push({ row, prior })
    }
    return rows
  }, BACKGROUND_CONTEXT)
  if (!checked) return held
  return local.transactionSync(() => {
    const fresh = []
    for (const { row, prior } of checked) {
      if (prior) markInboxAdmitted(local, [row.id], prior.id, now)
      else fresh.push(row)
    }
    const batch = coalesceInboxBatch(fresh)
    if (batch) reserveInboxBatch(local, batch)
    return batch
  })
}

/** Drain due queued events into Pi with coalescing, session isolation, and retry backoff. */
export async function dispatchInbox(
  local: LocalDb,
  harness: Harness,
  storage: DurableObjectStorage,
  serialize: <T>(operation: () => Promise<T>) => Promise<T>,
  prepare: (source: InboxEventSource) => Promise<void>,
  admit: (
    draft: SubmissionDraft,
    actorKind: 'user' | 'agent' | 'system',
    options?: AdmitOptions,
  ) => Promise<{ id: number }>,
): Promise<void> {
  for (let round = 0; round < 5; round++) {
    const batch = await serialize(() => nextInboxBatch(local, harness, Date.now()))
    if (!batch) break
    const ids = batch.batch.map((row) => row.id)
    try {
      const existing = await submissionOf(harness, batch.requestId)
      if (existing) {
        await serialize(async () => {
          markInboxAdmitted(local, ids, existing.id, Date.now())
        })
        continue
      }

      await prepare(batch.primarySource)
      const actorKind: 'user' | 'agent' | 'system' =
        batch.primarySource === 'user'
          ? 'user'
          : batch.primarySource === 'peer'
            ? 'agent'
            : 'system'
      const draft: SubmissionDraft = {
        type: 'input',
        requestId: batch.requestId,
        whenBusy: batch.whenBusy === 'interrupt' ? 'followUp' : batch.whenBusy,
        content: batch.content,
        entry:
          batch.primarySource === 'user'
            ? { kind: 'kodama.operator-message' }
            : {
                kind: 'kodama.event-message',
                data: { source: batch.primarySource, count: batch.batch.length },
              },
      }
      const submission = await admit(draft, actorKind, {
        interrupt: batch.whenBusy === 'interrupt',
        sessionMode: batch.sessionMode,
      })
      await serialize(async () => {
        markInboxAdmitted(local, ids, submission.id, Date.now())
      })
    } catch (error) {
      if (isBusyForNewSessionError(error)) {
        await serialize(async () => {
          clearInboxBatchReservation(local, ids)
        })
        // Wait until the active session finishes before isolating a fresh session context.
        await setAlarmNoLaterThan(storage, 'inbox', Date.now() + 5_000)
        return
      }
      await serialize(async () => {
        const accepted = await submissionOf(harness, batch.requestId)
        if (accepted) {
          markInboxAdmitted(local, ids, accepted.id, Date.now())
          return
        }
        if (permanentInboxRefusal(error)) {
          settleInboxEvents(local, ids, Date.now())
        } else {
          retryInboxBatch(local, batch.batch, Date.now())
        }
      })
      break
    }
  }
  await serialize(() => rearmInbox(local, storage))
}
