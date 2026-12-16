/**
 * Alarm-driven event inbox dispatcher: drains queued events, coalesces bursts, isolates
 * `sessionMode: 'new'` sessions via `root.reset()` when idle, and handles `whenBusy: 'interrupt'`.
 *
 * @see docs/agents.md — Event inbox
 * @module
 */
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { InboxDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { EntryRecord, Harness, SubmissionDraft, Tx } from '@earendil-works/pi-durable'
import type { InboxEventSource } from '../protocol.ts'
import type { CoalescedInboxBatch } from './local-db/inbox.repository.ts'
import type { LocalDb } from './local-db/local.ts'
import {
  deferInboxBatch,
  coalesceInboxBatch,
  failInboxEvent,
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
  /** Persist any recovery fence only once Pi admission can no longer be ruled out. */
  beforeSubmit?: () => void
  expectedVersion?: number
  interrupt?: boolean
  sessionMode?: 'resume' | 'new'
  /** Only public sends may use an inbox alias; both paths preflight new submissions. */
  directMessage?: 'public' | 'tracked'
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

function membershipOf(entry: EntryRecord | undefined, held: CoalescedInboxBatch) {
  if (!entry) return 'unknown'
  const message = entry.model?.[0]
  return message?.role === 'user' && message.content === held.content ? 'batch' : 'distinct'
}

async function legacyMembership(tx: Tx, held: CoalescedInboxBatch) {
  const prior = await tx.submissionByRequest(ROOT_CONVERSATION_ID, held.requestId)
  if (prior?.type !== 'input') return 'distinct'
  if (prior.status === 'queued') {
    const inbox = await tx.doc(InboxDoc, ROOT_CONVERSATION_ID)
    const item = inbox.items.find((candidate) => candidate.id === prior.id)
    if (!item) return 'unknown'
    return item.mode !== 'write' && item.content === held.content ? 'batch' : 'distinct'
  }
  // A withdrawn queued input was never placed; a pruned entry was placed and may have run.
  if (prior.entry === undefined) return 'distinct'
  const entry = await tx.entry(prior.entry)
  return entry ? membershipOf(entry, held) : prior.entry
}

async function nextInboxBatch(
  local: LocalDb,
  harness: Harness,
  now: number,
  archivedEntry: (id: number) => Promise<EntryRecord | undefined>,
) {
  retainInbox(local, now)
  const held = reservedInboxBatch(local)
  if (held && (held.batch.length === 1 || held.requestId !== held.batch[0]?.requestId)) return held
  const due = held?.batch ?? pendingInboxEvents(local, now)
  if (due.length === 0) return undefined
  const checked = await harness.commit(async (tx) => {
    const membership = held ? await legacyMembership(tx, held) : 'distinct'
    if (membership === 'batch') return undefined
    const rows = []
    for (const row of due) {
      const prior = await tx.submissionByRequest(ROOT_CONVERSATION_ID, row.requestId)
      rows.push({ row, prior })
    }
    return { rows, membership }
  }, BACKGROUND_CONTEXT)
  if (!checked) return held
  const membership =
    held && typeof checked.membership === 'number'
      ? membershipOf(await archivedEntry(checked.membership), held)
      : checked.membership
  if (membership === 'batch') return held
  return local.transactionSync(() => {
    const fresh = []
    for (const { row, prior } of checked.rows) {
      if (prior) markInboxAdmitted(local, [row.id], prior.id, now)
      else if (membership === 'unknown') {
        failInboxEvent(local, row, now, true)
        console.error(`Legacy inbox membership is unknown for event ${row.id}; not replaying`)
      } else fresh.push(row)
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
  archivedEntry: (id: number) => Promise<EntryRecord | undefined>,
): Promise<void> {
  for (let round = 0; round < 5; round++) {
    const batch = await serialize(() => nextInboxBatch(local, harness, Date.now(), archivedEntry))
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
                data: {
                  source: batch.primarySource,
                  count: batch.batch.length,
                  // Only the internal decision path can mint a colon-delimited request ID.
                  ...(batch.primarySource === 'approval' &&
                  batch.batch.length === 1 &&
                  batch.batch[0]?.requestId.endsWith(':approve')
                    ? { approvalId: batch.batch[0].requestId.split(':')[1] ?? '' }
                    : {}),
                },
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
          deferInboxBatch(local, ids, Date.now() + 5_000)
        })
        continue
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
