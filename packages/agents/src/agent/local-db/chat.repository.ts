/** Durable execution journal. The latest 512 entries stay hot even after export. @module */
import type { SubmissionId } from '@earendil-works/pi-durable'
import type { ChatStep, ChatVersion } from '../../protocol.ts'
import type { LocalDb } from './local.ts'

const prefix = 'kodama:chat-step:'
const cursorKey = 'kodama:chat-cursor'
const settling = 'kodama:chat-settling:'
const textKey = (seq: number) => 'kodama:chat-text:' + String(seq).padStart(16, '0')
const textLimit = 65_536
const speechBatchSize = 16
interface Speech {
  role: 'user' | 'peer' | 'assistant'
  text: string
}
interface ArchivedSpeech extends Speech {
  seq: number
  truncated: boolean
}
const capacity = 512
const batchSize = 256
const key = (seq: number) => prefix + String(seq).padStart(16, '0')

type RecordedStep = ChatStep & {
  seq: number
  at: number
  submissionIds: readonly SubmissionId[]
  version: ChatVersion
}

/** The host binds version metadata; callers supply only Pi IDs and diagnostics. */
export type RecordChat = (
  submissionIds: readonly SubmissionId[],
  step: ChatStep,
  speech?: Speech,
) => void

interface Cursor {
  last: number
  archived: number
  pending?: number
}

function cursor(db: LocalDb) {
  return db.kv.get<Cursor>(cursorKey) ?? { last: 0, archived: 0 }
}

/** Sequence numbers preserve ordering even when multiple steps share a millisecond. */
export function recordChatStep(
  db: LocalDb,
  submissionIds: readonly SubmissionId[],
  step: ChatStep,
  version: ChatVersion,
  speech?: Speech,
): void {
  if (!submissionIds.length) return
  db.transactionSync(() => {
    const state = cursor(db)
    const seq = state.last + 1
    db.kv.put(key(seq), {
      ...step,
      seq,
      at: Date.now(),
      submissionIds,
      version,
    } satisfies RecordedStep)
    // Private text is never part of the hot journal or the diagnostics RPC.
    if (speech?.text) {
      // Avoid leaving a lone high surrogate at the JSONL boundary.
      const text = speech.text.slice(0, textLimit).replace(/[\uD800-\uDBFF]$/u, '')
      db.kv.put(textKey(seq), {
        seq,
        role: speech.role,
        text,
        truncated: speech.text.length > text.length,
      } satisfies ArchivedSpeech)
    }
    if (step.message === 'chat.admitted' && !step.replay) {
      for (const id of submissionIds) db.kv.put(settling + String(id), id)
    }
    if (step.message === 'chat.settled') {
      for (const id of submissionIds) db.kv.delete(settling + String(id))
    }
    db.kv.put(cursorKey, { ...state, last: seq })
    if (seq > capacity && seq - capacity <= state.archived) db.kv.delete(key(seq - capacity))
  })
}

/** Receipt checks survive eviction even if the original admission has already been exported. */
export function unsettledChatIds(db: LocalDb) {
  return Array.from(db.kv.list<SubmissionId>({ prefix: settling }), ([, id]) => id)
}

/** Never scan the export backlog on the interactive read path. */
export function recentChatSteps(db: LocalDb) {
  return Array.from(
    db.kv.list<RecordedStep>({ prefix, reverse: true, limit: capacity }),
    ([, step]) => step,
  ).reverse()
}

/** Whether any records have not reached the archive yet. */
export function pendingChatSteps(db: LocalDb) {
  const { last, archived } = cursor(db)
  return last - archived
}

/** Pin the range before R2 I/O so a crash and more appends cannot change its retry key. */
export function claimChatBatch(db: LocalDb) {
  return db.transactionSync(() => {
    const state = cursor(db)
    if (state.last === state.archived) return undefined
    const first = state.archived + 1
    const upper = state.pending ?? Math.min(state.archived + batchSize, state.last)
    // Bound peak JSON/gzip memory even for unusually long answers.
    const speech = Array.from(
      db.kv.list<ArchivedSpeech>({
        start: textKey(first),
        end: textKey(upper + 1),
        limit: speechBatchSize,
      }),
      ([, line]) => line,
    )
    const last = state.pending ?? speech[speechBatchSize - 1]?.seq ?? upper
    const events = Array.from(
      db.kv.list<RecordedStep>({ start: key(first), end: key(last + 1) }),
      ([, step]) => step,
    )
    if (events.length !== last - first + 1 || events.some((event, i) => event.seq !== first + i))
      throw new Error('Chat journal sequence gap')
    db.kv.put(cursorKey, { ...state, pending: last })
    return { first, last, events, speech }
  })
}

/** A late completion cannot acknowledge a newer range or discard concurrent appends. */
export function acknowledgeChatBatch(
  db: LocalDb,
  through: number,
  speech: readonly ArchivedSpeech[],
) {
  db.transactionSync(() => {
    const state = cursor(db)
    if (state.pending !== through) return
    for (const { seq } of speech) db.kv.delete(textKey(seq))
    for (let seq = state.archived + 1; seq <= Math.min(through, state.last - capacity); seq++)
      db.kv.delete(key(seq))
    db.kv.put(cursorKey, { last: state.last, archived: through } satisfies Cursor)
  })
}
