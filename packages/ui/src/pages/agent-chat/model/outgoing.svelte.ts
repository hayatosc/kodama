import {
  AttachmentFilename,
  AttachmentRef,
  HandoffRewriteSchema,
  MAX_ATTACHMENT_BYTES,
} from '@kodama/agents/events'
import * as v from 'valibot'
import { messageLabel, type QueuedMessage } from '#features/compose-message/index.js'
import {
  reconcileRestored,
  settleSends,
  type OptimisticSend,
  type UserItem,
} from '../../../widgets/chat-transcript/model/transcript.js'
import { UNLABELED_QUEUE_TEXT } from './chat-state.svelte.js'

const STORAGE_KEY = 'kodama.outgoing'

type QueueRow = { submissionId: number }

export function localQueueId(requestId: string): number {
  let hash = 0
  for (const char of requestId) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0
  return hash < 0 ? hash : hash === 0 ? -1 : -hash
}

export function shownQueue(
  server: readonly QueuedMessage[],
  echoes: readonly OptimisticSend[],
): QueuedMessage[] {
  const extras = echoes.filter(
    (send) =>
      send.submissionId === undefined ||
      !server.some((row) => row.submissionId === send.submissionId),
  )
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
      text: messageLabel(send.text, send.attachments),
    })),
    ...labeled,
  ]
}

const StoredSend: v.GenericSchema<OptimisticSend> = v.object({
  requestId: v.string(),
  handoffRewrite: v.optional(HandoffRewriteSchema),
  agentId: v.string(),
  text: v.string(),
  attachments: v.optional(
    v.array(
      v.union([
        AttachmentRef,
        v.object({
          missing: v.literal(true),
          filename: AttachmentFilename,
          size: v.pipe(
            v.number(),
            v.safeInteger(),
            v.minValue(0),
            v.maxValue(MAX_ATTACHMENT_BYTES),
          ),
        }),
      ]),
    ),
  ),
  whenBusy: v.picklist(['steer', 'followUp']),
  phase: v.picklist(['sending', 'failed']),
  seenKeys: v.array(v.string()),
  newestId: v.optional(v.number()),
  submissionId: v.optional(v.number()),
  seenQueued: v.optional(v.boolean()),
  session: v.optional(v.boolean()),
})

function isOutgoing(value: unknown): value is OptimisticSend {
  return v.is(StoredSend, value)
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

function writeStored(sends: readonly OptimisticSend[]): void {
  try {
    const stored = sends.map(({ session: _session, attachments, ...send }) => ({
      ...send,
      attachments: attachments?.map((item) =>
        'file' in item ? { missing: true, filename: item.filename, size: item.size } : item,
      ),
    }))
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stored))
  } catch {}
}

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
    load(): void {
      if (typeof sessionStorage === 'undefined') return
      const stored = readStored().map(({ session: _session, ...send }) => send)
      if (!sameSends(sends, stored)) commit(stored)
    },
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
