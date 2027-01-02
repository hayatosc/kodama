import { utf8ByteLength } from '@earendil-works/chord/output'
import type { Context } from '@earendil-works/chord/context'
import {
  AgentDoc,
  InboxDoc,
  LiveDoc,
  ProviderDoc,
  UsageDoc,
  type ConversationId,
  type ConversationView,
  type Cursor,
  type Harness,
  type TaskId,
  type JsonObject,
  type WatchCall,
  type WatchEnd,
} from '@earendil-works/pi-durable'
import type { AgentEvent } from '../../../protocol.ts'
import type { AgentEventStream, Publication } from './event-types.ts'
import { snapshotOf } from './event-projection.ts'
import { translate } from './event-translation.ts'

type Revision = Extract<WatchCall<ConversationView>, { kind: 'value' }>
type Update = { publication: Publication; context: Context; changesView: boolean }

const mountedKinds = new Set(
  [AgentDoc, InboxDoc, LiveDoc, ProviderDoc, UsageDoc].map((doc) => doc.definition.kind),
)

function changesView(id: ConversationId, publication: Publication): boolean {
  return publication.changes.some((change) => {
    if (change.type === 'entry') return change.value.conversationId === id
    return (
      change.type === 'document' &&
      change.conversationId === id &&
      change.record.key === undefined &&
      change.record.createdAt !== change.record.retiredAt &&
      mountedKinds.has(change.record.kind)
    )
  })
}

const MAX_QUEUED_COMMITS = 256
const MAX_QUEUED_BYTES = 4 * 1024 * 1024

export async function watchEvents(
  harness: Harness,
  conversationId: ConversationId,
  context: Context,
): Promise<AgentEventStream> {
  const held = await harness.commit(async (tx) => {
    const generations = new Set<TaskId>()
    let cursor: Cursor | undefined
    do {
      const page = await tx.scanTasks({ status: 'completing' }, 64, cursor)
      for (const task of page.items) {
        if (task.kind === 'pi.generation' && task.conversationId === conversationId)
          generations.add(task.id)
      }
      cursor = page.next
    } while (cursor)
    return generations
  }, context)
  const nestedResults = new Map<TaskId, JsonObject>()
  let current: ConversationView | undefined
  const revisions: Revision[] = []
  const pending: Update[] = []
  let ended = false
  let detachView: (() => void) | undefined
  const closed = Promise.withResolvers<WatchEnd>()
  let listener: ((events: readonly AgentEvent[], context: Context) => Promise<void>) | undefined
  const queue: { events: readonly AgentEvent[]; context: Context; bytes: number }[] = []
  let queuedBytes = 0
  let pumping = false

  const finish = (end: WatchEnd) => {
    if (ended) return
    ended = true
    detachView?.()
    detachFollow()
    revisions.length = 0
    pending.length = 0
    queue.length = 0
    queuedBytes = 0
    held.clear()
    nestedResults.clear()
    closed.resolve(end)
  }
  const failed = (error: unknown) =>
    finish({
      kind: 'listener_error',
      error: error instanceof Error ? error : new Error(String(error)),
    })
  const overflow = () => failed(new Error('Event subscriber fell behind'))
  const pump = async () => {
    if (pumping || listener === undefined) return
    pumping = true
    try {
      while (!ended && queue.length > 0) {
        const item = queue.shift()
        if (!item) break
        queuedBytes -= item.bytes
        await listener(item.events, item.context)
      }
    } catch (error) {
      failed(error)
    } finally {
      pumping = false
    }
  }
  const publish = (update: Update, view?: Revision) => {
    if (ended || !current) return
    const before = current
    current = view?.value ?? current
    try {
      const events = translate(
        conversationId,
        before,
        current,
        view?.ops ?? [],
        update.publication,
        held,
        nestedResults,
      )
      if (!events.length) return
      const bytes = pumping || !listener ? utf8ByteLength(JSON.stringify(events)) : 0
      queuedBytes += bytes
      if (queue.length >= MAX_QUEUED_COMMITS || queuedBytes > MAX_QUEUED_BYTES) return overflow()
      queue.push({ events, context: update.context, bytes })
      void pump()
    } catch (error) {
      failed(error)
    }
  }

  const flush = () => {
    if (!current) return
    while (pending.length) {
      const next = pending[0]
      if (!next || (next.changesView && !revisions.length)) return
      pending.shift()
      publish(next, next.changesView ? revisions.shift() : undefined)
    }
  }
  const detachFollow = harness.followCommits((publication, commitContext) => {
    if (ended) return
    if (pending.length >= MAX_QUEUED_COMMITS) return overflow()
    pending.push({
      publication,
      context: commitContext,
      changesView: changesView(conversationId, publication),
    })
    flush()
  })
  try {
    const observation = await harness.observeConversation(
      conversationId,
      {
        advance(call) {
          if (ended || call.kind !== 'value') return
          if (revisions.length >= MAX_QUEUED_COMMITS) return overflow()
          revisions.push(call)
          flush()
        },
        end: finish,
      },
      context,
    )
    if (ended) observation.detach()
    else detachView = () => observation.detach()
    current = observation.value
    const snapshot = snapshotOf(current)
    // Pi attaches the view on the session line. Its initial value includes the
    // prefix without revisions, but never includes task or submission records.
    let reflected = pending.filter((update) => update.changesView).length - revisions.length
    for (const update of pending) {
      if (reflected <= 0) break
      if (!update.changesView) continue
      reflected--
      update.changesView = false
      update.publication = {
        changes: update.publication.changes.filter((change) => change.type !== 'entry'),
      }
    }
    flush()
    return {
      snapshot,
      hasQueuedSubmission(id) {
        return queue.some(({ events }) =>
          events.some((event) => event.type === 'submission' && event.record.id === id),
        )
      },
      start(nextListener) {
        listener = nextListener
        void pump()
      },
      stop() {
        finish({ kind: 'stopped' })
        return closed.promise
      },
      closed: closed.promise,
    }
  } catch (error) {
    failed(error)
    throw error
  }
}
