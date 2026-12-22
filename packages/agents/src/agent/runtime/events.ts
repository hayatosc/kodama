import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { InboxDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type {
  EntryId,
  EntryRecord,
  Harness,
  Submission,
  SubmissionRecord,
} from '@earendil-works/pi-durable'
import { readSnapshot, watchEvents, type AgentEventStream } from './agent-events.ts'
import { encodeAgentEvent } from '../../events.ts'
import { harnessStorage } from './harness.ts'
import { operatorInput } from './inputs.ts'
import type { AgentEvent, AgentSendEvent, SnapshotEvent } from '../../protocol.ts'

const context = BACKGROUND_CONTEXT

type Delivery = { events: readonly AgentSendEvent[]; close?: boolean }

function isSettled(record: SubmissionRecord | undefined): record is SubmissionRecord {
  return record?.status === 'done' || record?.status === 'unanswered'
}

// Pi's wire items carry only id and mode. Intersect with the live document by
// id so a queued approval never looks like an unlabeled operator message.
async function composerEvent(harness: Harness, event: AgentSendEvent): Promise<AgentSendEvent> {
  if (event.type !== 'snapshot' && event.type !== 'inbox_update') return event
  const items = event.type === 'snapshot' ? event.inbox : event.items
  if (!items.length) return event
  const inbox = await harness.snapshot(InboxDoc, ROOT_CONVERSATION_ID, context)
  const visible = new Set(
    inbox?.items
      .filter((item) => {
        if (item.mode === 'write' || item.entry?.kind !== 'kodama.event-message') return true
        const data = item.entry.data
        return !(data && typeof data === 'object' && 'source' in data && data.source === 'approval')
      })
      .map((item) => item.id),
  )
  const queued = items.filter((item) => visible.has(item.id))
  return event.type === 'snapshot' ? { ...event, inbox: queued } : { ...event, items: queued }
}

function eventStream(
  harness: Harness,
  watch: AgentEventStream,
  initial: Delivery,
  select: (event: AgentEvent) => Promise<Delivery>,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  let ended = false
  let demand = false
  let wake: (() => void) | undefined
  return new ReadableStream({
    type: 'bytes',
    start(controller) {
      const deliver = async ({ events, close }: Delivery) => {
        for (const event of events) {
          if (!demand && !ended)
            await new Promise<void>((resolve) => {
              wake = resolve
            })
          if (ended) return
          demand = false
          const frame = await composerEvent(harness, event)
          if (ended) return
          controller.enqueue(encoder.encode(encodeAgentEvent(frame)))
        }
        if (close) void watch.stop()
      }
      const opening = deliver(initial)
      watch.start(async (events) => {
        await opening
        for (const event of events) {
          if (ended) return
          const delivery = await select(event)
          await deliver(delivery)
          if (delivery.close) return
        }
      })
      const finish = (failed: boolean) => {
        if (ended) return
        ended = true
        wake?.()
        if (failed) controller.error(new Error('Agent event subscription failed'))
        else controller.close()
      }
      void opening.catch(() => {
        finish(true)
        return watch.stop()
      })
      void watch.closed.then((end) => {
        finish(end.kind === 'failed' || end.kind === 'listener_error')
      })
    },
    pull() {
      demand = true
      wake?.()
      wake = undefined
    },
    async cancel() {
      ended = true
      wake?.()
      await watch.stop()
    },
  })
}

async function interruptedSubmission(
  harness: Harness,
  snapshot: SnapshotEvent,
): Promise<SubmissionRecord | undefined> {
  if (snapshot.run) return undefined
  const storage = harnessStorage(harness)
  if (!storage) return undefined
  const page = await storage.scanSubmissions(
    { conversationId: ROOT_CONVERSATION_ID, order: 'descending' },
    32,
    undefined,
    context,
  )
  for (const record of page.items) {
    if (record.type !== 'input' || record.status === 'queued' || record.status === 'placed')
      continue
    if (record.status !== 'unanswered' || record.entry === undefined) return undefined
    if (record.reason === 'model_error')
      return snapshot.entries.some((entry) => entry.id === record.entry) ? record : undefined
    if (record.reason !== 'aborted') return undefined
    const stored = await storage.entry(record.entry, context)
    return stored && operatorInput(stored.entry) ? record : undefined
  }
  return undefined
}

export async function subscribeEvents(harness: Harness): Promise<ReadableStream<Uint8Array>> {
  const watch = await watchEvents(harness, ROOT_CONVERSATION_ID, context)
  try {
    const interrupted = await interruptedSubmission(harness, watch.snapshot)
    const initial: AgentSendEvent[] = [watch.snapshot]
    if (interrupted && !watch.hasQueuedSubmission(interrupted.id))
      initial.push({ type: 'submission', record: interrupted })
    return eventStream(harness, watch, { events: initial }, async (event) => ({
      events: [event],
    }))
  } catch (error) {
    await watch.stop()
    throw error
  }
}

type ArchivedEntry = (id: EntryId) => Promise<EntryRecord | undefined>

async function replaySnapshot(
  harness: Harness,
  record: SubmissionRecord,
  archivedEntry?: ArchivedEntry,
): Promise<SnapshotEvent> {
  const snapshot = await readSnapshot(harness, context)
  const answer = record.answer
  if (answer === undefined || snapshot.entries.some((entry) => entry.id === answer)) return snapshot
  const entry =
    (await harness.commit((tx) => tx.entry(answer), context)) ?? (await archivedEntry?.(answer))
  if (
    !entry ||
    entry.id !== answer ||
    entry.conversationId !== ROOT_CONVERSATION_ID ||
    entry.kind !== 'pi.assistant'
  )
    throw new Error('answer_unavailable')
  return { ...snapshot, entries: [entry, ...snapshot.entries] }
}

export async function sendEvents(
  harness: Harness,
  requestId: string,
  admit: () => Promise<Submission>,
  archivedEntry?: ArchivedEntry,
): Promise<ReadableStream<Uint8Array>> {
  const watch = await watchEvents(harness, ROOT_CONVERSATION_ID, context)
  try {
    const submission = await admit()
    const submissionId = submission.id
    const receipt = () => submission.status(context)
    const existing = await receipt()
    const accepted = { type: 'accepted' as const, requestId, submissionId }
    if (isSettled(existing)) {
      await watch.stop()
      const snapshot = await replaySnapshot(harness, existing, archivedEntry)
      const events: AgentSendEvent[] = [
        accepted,
        await composerEvent(harness, snapshot),
        { type: 'submission', record: existing },
      ]
      return new Blob(events.map(encodeAgentEvent)).stream()
    }
    let active = watch.snapshot.run?.inputs.some((id) => id === submissionId) ?? false
    return eventStream(harness, watch, { events: [accepted, watch.snapshot] }, async (event) => {
      if (event.type === 'snapshot') {
        active = event.run?.inputs.some((id) => id === submissionId) ?? false
        const current = await receipt()
        if (isSettled(current)) {
          return {
            events: [
              await replaySnapshot(harness, current, archivedEntry),
              { type: 'submission', record: current },
            ],
            close: true,
          }
        }
        return { events: [event] }
      }
      if (event.type === 'submission') {
        if (event.record.id !== submissionId) return { events: [] }
        if (event.record.status === 'placed') active = true
        return { events: [event], close: isSettled(event.record) }
      }
      if (event.type === 'run_start') active = event.inputs.some((id) => id === submissionId)
      const include = active && event.type !== 'inbox_update' && event.type !== 'agent_changed'
      return { events: include ? [event] : [] }
    })
  } catch (error) {
    await watch.stop()
    throw error
  }
}
