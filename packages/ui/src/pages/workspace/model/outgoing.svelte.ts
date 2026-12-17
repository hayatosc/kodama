/**
 * Sends the screen has made and the transcript has not caught up with yet. The list is raw state:
 * it is replaced, never mutated, and the view derives the bubbles from it. Streaming must not be
 * a dependency, or every token would rebuild the list.
 *
 * @module
 */

import { isRecord } from '#shared/lib/record.js'
import { UNLABELED_QUEUE_TEXT } from './live.svelte.js'
import { reconcileRestored, settleSends, type OptimisticSend } from './transcript.js'
import type { QueuedMessage } from '#features/compose-message/index.js'

const STORAGE_KEY = 'kodama.outgoing'

type UserItem = { kind: string; key: string; text?: string }
type QueueRow = { submissionId: number }

/** A negative id so an unacked follow-up can sit in the queue list without colliding. */
export function localQueueId(requestId: string): number {
  let hash = 0
  for (const char of requestId) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0
  return hash < 0 ? hash : hash === 0 ? -1 : -hash
}

/** The queue the composer shows: local echoes first, without a second row for the same send. */
export function shownQueue(
  server: readonly QueuedMessage[],
  echoes: readonly OptimisticSend[],
): QueuedMessage[] {
  const extras = echoes.filter(
    (send) =>
      send.submissionId === undefined ||
      !server.some((row) => row.submissionId === send.submissionId),
  )
  // An unlabeled server row is the same follow-up before its ack.
  let placeholders = extras.filter((send) => send.submissionId === undefined).length
  const labeled = server.filter((row) => {
    if (row.text !== UNLABELED_QUEUE_TEXT || placeholders === 0) return true
    placeholders -= 1
    return false
  })
  return [
    ...extras.map((send) => ({
      submissionId: send.submissionId ?? localQueueId(send.requestId),
      mode: 'followUp' as const,
      text: send.text,
    })),
    ...labeled,
  ]
}

function isOutgoing(value: unknown): value is OptimisticSend {
  if (!isRecord(value)) return false
  const seen = value['seenKeys']
  return (
    typeof value['requestId'] === 'string' &&
    typeof value['agentId'] === 'string' &&
    typeof value['text'] === 'string' &&
    (value['whenBusy'] === 'steer' || value['whenBusy'] === 'followUp') &&
    (value['phase'] === 'sending' || value['phase'] === 'failed') &&
    Array.isArray(seen) &&
    seen.every((key) => typeof key === 'string') &&
    (value['submissionId'] === undefined || typeof value['submissionId'] === 'number')
  )
}

function readStored(): OptimisticSend[] {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isOutgoing)
  } catch {
    return []
  }
}

function sameSends(left: readonly OptimisticSend[], right: readonly OptimisticSend[]): boolean {
  return (
    left.length === right.length &&
    left.every((send, index) => {
      const other = right[index]
      return (
        other !== undefined &&
        send.requestId === other.requestId &&
        send.phase === other.phase &&
        send.seenQueued === other.seenQueued &&
        send.submissionId === other.submissionId
      )
    })
  )
}

/** `session` marks a send made in this document. A refresh must not inherit it. */
function writeStored(sends: readonly OptimisticSend[]): void {
  try {
    const stored = sends.map(({ session: _session, ...send }) => send)
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stored))
  } catch {
    // Private mode, or a full store: the bubbles still last until this document unloads.
  }
}

/**
 * The operator's in-flight sends. `all` is replaced as a whole (`$state.raw`), so a derived that
 * reads it updates when a send is added and not when a reply streams.
 */
export function createOutgoing() {
  let sends = $state.raw<OptimisticSend[]>([])

  function commit(next: OptimisticSend[]): void {
    sends = next
    writeStored(next)
  }

  return {
    get all(): readonly OptimisticSend[] {
      return sends
    },
    /** Loads what the last document stored, without deciding yet whether each send landed. */
    load(): void {
      if (typeof sessionStorage === 'undefined') return
      const stored = readStored().map(({ session: _session, ...send }) => send)
      if (!sameSends(sends, stored)) commit(stored)
    },
    /**
     * After the first snapshot: drop what the transcript or queue already explains, and turn any
     * other restored `sending` echo into a retry. Sends made in this document stay in flight.
     */
    reconcile(
      agentId: string | undefined,
      items: readonly UserItem[],
      queue: readonly QueueRow[],
    ): void {
      const next = reconcileRestored(sends, agentId, items, queue)
      if (!sameSends(sends, next)) commit(next)
    },
    add(echo: OptimisticSend): void {
      commit([...sends, { ...echo, session: true }])
    },
    patch(requestId: string, patch: Partial<OptimisticSend>): void {
      commit(sends.map((send) => (send.requestId === requestId ? { ...send, ...patch } : send)))
    },
    remove(requestId: string): void {
      commit(sends.filter((send) => send.requestId !== requestId))
    },
    /** Writes the list with this conversation's caught-up sends removed. */
    settle(
      agentId: string | undefined,
      items: readonly UserItem[],
      queue: readonly QueueRow[],
    ): void {
      const next = settleSends(sends, agentId, items, queue)
      if (!sameSends(sends, next)) commit(next)
    },
  }
}

export type OutgoingStore = ReturnType<typeof createOutgoing>
