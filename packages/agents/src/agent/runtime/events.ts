import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { InboxDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { Harness, Submission, SubmissionRecord } from '@earendil-works/pi-durable'
import { watchEvents, type AgentEventStream } from './agent-events.ts'
import { encodeAgentEvent } from '../../events.ts'
import { harnessStorage } from './harness.ts'
import { operatorInput } from './inputs.ts'
import type { AgentEvent, AgentSendEvent } from '../../protocol.ts'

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
      void opening.catch(() => watch.stop())
      void watch.closed.then((end) => {
        if (ended) return
        ended = true
        wake?.()
        if (end.kind === 'failed' || end.kind === 'listener_error') {
          controller.error(new Error('Agent event subscription failed'))
        } else controller.close()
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

async function stoppedSubmission(
  harness: Harness,
  running: boolean,
): Promise<SubmissionRecord | undefined> {
  if (running) return undefined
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
    if (record.status !== 'unanswered' || record.reason !== 'aborted') return undefined
    if (record.entry === undefined) return undefined
    const stored = await storage.entry(record.entry, context)
    return stored && operatorInput(stored.entry) ? record : undefined
  }
  return undefined
}

export async function subscribeEvents(harness: Harness): Promise<ReadableStream<Uint8Array>> {
  const watch = await watchEvents(harness, ROOT_CONVERSATION_ID, context)
  const stopped = await stoppedSubmission(harness, watch.snapshot.run !== undefined)
  const initial: AgentSendEvent[] = stopped
    ? [watch.snapshot, { type: 'submission', record: stopped }]
    : [watch.snapshot]
  return eventStream(harness, watch, { events: initial }, async (event) => ({
    events: [event],
  }))
}

export async function sendEvents(
  harness: Harness,
  requestId: string,
  admit: () => Promise<Submission>,
): Promise<ReadableStream<Uint8Array>> {
  let watch = await watchEvents(harness, ROOT_CONVERSATION_ID, context)
  try {
    const submission = await admit()
    const submissionId = submission.id
    const receipt = () => submission.status(context)
    const existing = await receipt()
    const settled = isSettled(existing)
    if (settled) {
      await watch.stop()
      watch = await watchEvents(harness, ROOT_CONVERSATION_ID, context)
    }
    let active = watch.snapshot.run?.inputs.some((id) => id === submissionId) ?? false
    const initial: AgentSendEvent[] = [
      { type: 'accepted', requestId, submissionId },
      watch.snapshot,
    ]
    if (settled) initial.push({ type: 'submission', record: existing })
    return eventStream(harness, watch, { events: initial, close: settled }, async (event) => {
      if (event.type === 'snapshot') {
        active = event.run?.inputs.some((id) => id === submissionId) ?? false
        const current = await receipt()
        if (isSettled(current)) {
          const latest = await watchEvents(harness, ROOT_CONVERSATION_ID, context)
          try {
            return {
              events: [latest.snapshot, { type: 'submission', record: current }],
              close: true,
            }
          } finally {
            await latest.stop()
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
      if (event.type === 'run_end') active = false
      return { events: include ? [event] : [] }
    })
  } catch (error) {
    await watch.stop()
    throw error
  }
}
