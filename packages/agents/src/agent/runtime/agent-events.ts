import * as v from 'valibot'
import { utf8ByteLength } from '@earendil-works/chord/output'
import type { Context } from '@earendil-works/chord/context'
import type { JsonValue } from '@earendil-works/chord/json'
import {
  AgentDoc,
  InboxDoc,
  LiveDoc,
  NestedCallDoc,
  ProviderDoc,
  UsageDoc,
  type CommitPublication,
  type ConversationId,
  type ConversationView,
  type Cursor,
  type EntryRecord,
  type Harness,
  type SubmissionId,
  type TaskId,
  type JsonObject,
  type ToolSlot,
  type WatchCall,
  type WatchEnd,
} from '@earendil-works/pi-durable'
import type { AssistantMessage } from '@earendil-works/pi-ai'
import { isRecord } from '../../lib/record.ts'
import { withoutOrphanedResults } from './history.ts'
import type {
  AgentCompactionStatus,
  AgentEvent,
  AgentMessageChange,
  AgentNestedToolSlot,
  AgentToolSlot,
  SnapshotEvent,
} from '../../protocol.ts'
export type { SnapshotEvent } from '../../protocol.ts'

type Publication = Pick<CommitPublication, 'changes'>

declare module '@earendil-works/pi-durable' {
  interface Session {
    followCommits(listener: (publication: Publication, context: Context) => void): () => void
  }
}

function isAssistantBlock(value: unknown): value is AssistantMessage['content'][number] {
  return isRecord(value) && typeof value['type'] === 'string'
}

type SnapshotGeneration = NonNullable<SnapshotEvent['generation']>

type Live = {
  run?: { taskId?: TaskId; inputs: readonly SubmissionId[] }
  generation?: SnapshotGeneration
  tools?: readonly ToolSlot[]
  nestedTools?: readonly AgentNestedToolSlot[]
  compactions?: readonly {
    taskId: TaskId
    trigger: AgentCompactionStatus['reason']
    blocking: boolean
    attempt: number
  }[]
  compactionFailure?: { taskId: TaskId; trigger: AgentCompactionStatus['reason']; error: string }
}

type Inbox = {
  items?: readonly { id: SubmissionId; mode: 'steer' | 'followUp' | 'write' }[]
}

type TaskChange = {
  id: TaskId
  kind: string
  state: {
    status: string
    checkpoint?: { arguments?: JsonObject }
    outcome?: { status: string; error?: { message: string }; reason?: string }
  }
}

const liveSchema = v.custom<Live>(isRecord)
const inboxSchema = v.custom<Inbox>(isRecord)
const usageSchema = v.custom<SnapshotEvent['usage']>(isRecord)
const taskChangeSchema = v.custom<TaskChange>(isRecord)
const nestedStateSchema = v.custom<{ taskId?: TaskId; result?: JsonObject }>(isRecord)

export interface AgentEventStream {
  readonly snapshot: SnapshotEvent
  hasQueuedSubmission(id: SubmissionId): boolean
  start(listener: (events: readonly AgentEvent[], context: Context) => Promise<void>): void
  stop(): Promise<WatchEnd>
  readonly closed: Promise<WatchEnd>
}

function parts(view: ConversationView) {
  const live = v.parse(liveSchema, view.docs['pi.live'] ?? {})
  const inbox =
    view.docs['pi.inbox'] === undefined ? undefined : v.parse(inboxSchema, view.docs['pi.inbox'])
  const agent = view.docs['pi.agent']
  const usage = v.parse(usageSchema, view.docs['pi.usage'] ?? { models: {}, tools: {} })
  return { live, inbox, agent, usage }
}

function queued(inbox: Inbox | undefined): SnapshotEvent['inbox'] {
  return (inbox?.items ?? []).map((item) => ({ id: item.id, mode: item.mode }))
}

function compactionsOf(live: Live): AgentCompactionStatus[] {
  return (live.compactions ?? []).map(({ taskId, trigger, blocking, attempt }) => ({
    taskId,
    reason: trigger,
    blocking,
    attempt,
  }))
}

function toolSlot(slot: ToolSlot): AgentToolSlot {
  return {
    ...slot,
    status: slot.status === 'done' ? 'done' : slot.status === 'running' ? 'running' : 'pending',
    ...(slot.diagnostics === undefined
      ? {}
      : {
          diagnostics: slot.diagnostics.map(({ severity, message }) => ({ severity, message })),
        }),
  }
}

type NestedSlot = AgentNestedToolSlot & { callId: string }

function nestedSlot(slot: AgentNestedToolSlot): NestedSlot {
  return { ...slot, callId: `${slot.parentCallId}/${slot.taskId ?? '?'}` }
}

function snapshotOf(view: ConversationView): SnapshotEvent {
  const { live, inbox, agent, usage } = parts(view)
  const generation = live.generation
  return {
    type: 'snapshot',
    ...(view.before === undefined
      ? { entries: view.entries }
      : { entries: withoutOrphanedResults(view.entries), earlier: true }),
    ...(live.run === undefined ? {} : { run: { inputs: live.run.inputs } }),
    ...(generation === undefined
      ? {}
      : {
          generation: {
            attempt: generation.attempt,
            ...(generation.message === undefined ? {} : { message: generation.message }),
            ...(generation.retry === undefined
              ? {}
              : { retry: { at: generation.retry.at, error: generation.retry.error } }),
            ...(generation.deferred === undefined ? {} : { deferred: generation.deferred }),
          },
        }),
    tools: (live.tools ?? []).map(toolSlot),
    nestedTools: (live.nestedTools ?? []).map(nestedSlot),
    compactions: compactionsOf(live),
    ...(live.compactionFailure === undefined
      ? {}
      : {
          compactionFailure: {
            taskId: live.compactionFailure.taskId,
            reason: live.compactionFailure.trigger,
            error: live.compactionFailure.error,
          },
        }),
    inbox: queued(inbox),
    agent: agent ?? {},
    usage,
  }
}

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

type ToolEventCall = {
  toolCallId: string
  toolName: string
  taskId?: TaskId
  parentToolCallId?: string
  parentTaskId?: TaskId
}

function callOf(slot: AgentToolSlot | NestedSlot): ToolEventCall {
  if ('parentCallId' in slot) {
    return {
      toolCallId: `${slot.parentCallId}/${slot.taskId ?? '?'}`,
      toolName: slot.name,
      taskId: slot.taskId,
      parentToolCallId: slot.parentCallId,
      parentTaskId: slot.parentTaskId,
    }
  }
  return {
    toolCallId: slot.callId,
    toolName: slot.name,
    ...(slot.taskId === undefined ? {} : { taskId: slot.taskId }),
  }
}

function translate(
  conversationId: ConversationId,
  before: ConversationView,
  after: ConversationView,
  viewOps: readonly (readonly unknown[])[],
  publication: Publication,
  held: Set<TaskId>,
  nestedResults: Map<TaskId, JsonObject>,
): AgentEvent[] {
  const entries: EntryRecord[] = []
  const tasks = new Map<TaskId, TaskChange>()
  const submissions: Extract<AgentEvent, { type: 'submission' }>['record'][] = []
  for (const change of publication.changes) {
    if (
      change.type === 'document' &&
      change.kind === 'change' &&
      change.record.kind === NestedCallDoc.definition.kind &&
      change.conversationId === conversationId
    ) {
      const state = v.parse(nestedStateSchema, change.value)
      if (state.taskId !== undefined && state.result !== undefined) {
        nestedResults.set(state.taskId, state.result)
      }
    }
    if (change.type === 'entry' && change.value.conversationId === conversationId)
      entries.push(change.value)
    if (change.type === 'task' && change.value.conversationId === conversationId) {
      tasks.set(change.value.id, v.parse(taskChangeSchema, change.value))
    }
    if (change.type === 'submission' && change.value.conversationId === conversationId) {
      submissions.push(change.value)
    }
  }
  submissions.sort((a, b) => a.id - b.id)
  const was = parts(before)
  const now = parts(after)
  const events: AgentEvent[] = []

  const slotsBefore = new Map((was.live.tools ?? []).map((slot) => [slot.callId, slot]))
  const slots = now.live.tools ?? []
  const nestedBefore = new Map(
    (was.live.nestedTools ?? []).map((slot) => [slot.taskId, nestedSlot(slot)]),
  )
  const nestedNow = (now.live.nestedTools ?? []).map(nestedSlot)

  for (const slot of slots) {
    const previous = slotsBefore.get(slot.callId)
    if (slot.status !== 'running' || previous?.status === 'running') continue
    const checkpoint =
      slot.taskId === undefined ? undefined : tasks.get(slot.taskId)?.state.checkpoint
    events.push({
      type: 'tool_execution_start',
      ...callOf(toolSlot(slot)),
      args: checkpoint?.arguments ?? {},
    })
  }
  for (const slot of nestedNow) {
    const previous = nestedBefore.get(slot.taskId)
    if (slot.status !== 'running' || previous?.status === 'running') continue
    events.push({
      type: 'tool_execution_start',
      ...callOf(slot),
      args: slot.arguments,
    })
  }

  const partialBefore = was.live.generation?.message
  const partial = now.live.generation?.message
  if (partial !== undefined && partialBefore === undefined)
    events.push({ type: 'message_start', message: partial })
  else if (partial !== undefined && partial !== partialBefore) {
    events.push({
      type: 'message_update',
      usage: partial.usage,
      changes: messageChanges(viewOps, partial),
    })
  }

  for (const [index, slot] of slots.entries()) {
    const previous = slotsBefore.get(slot.callId)
    if (slot.status !== 'running' || previous?.status !== 'running') continue
    const update = toolUpdate(viewOps, ['tools', index], slot, previous)
    if (update === undefined) continue
    events.push({ type: 'tool_execution_update', ...callOf(toolSlot(slot)), ...update })
  }
  for (const [index, slot] of nestedNow.entries()) {
    const previous = nestedBefore.get(slot.taskId)
    if (slot.status !== 'running' || previous?.status !== 'running') continue
    const update = toolUpdate(viewOps, ['nestedTools', index], slot, previous)
    if (update === undefined) continue
    events.push({ type: 'tool_execution_update', ...callOf(slot), ...update })
  }

  const generation = now.live.generation
  const generationBefore = was.live.generation
  if (generation?.retry !== undefined && generationBefore?.retry === undefined) {
    const { at, error } = generation.retry
    events.push({ type: 'auto_retry_start', attempt: generation.attempt, at, errorMessage: error })
  }
  if (generationBefore?.retry !== undefined && generation?.retry === undefined) {
    events.push({ type: 'auto_retry_end', attempt: generationBefore.attempt })
  }
  if (
    generation?.deferred !== undefined &&
    generation.deferred.pollAt !== generationBefore?.deferred?.pollAt
  ) {
    events.push({ type: 'deferred_poll', pollAt: generation.deferred.pollAt })
  }

  const toolEnds: Extract<AgentEvent, { type: 'tool_execution_end' }>[] = []
  const endTool = (slot: AgentToolSlot | NestedSlot, entryId?: number) => {
    const entry = entries.find((candidate) => candidate.id === entryId)
    toolEnds.push({
      type: 'tool_execution_end',
      ...callOf(slot),
      ...(entry === undefined ? {} : { entry }),
    })
  }
  for (const previous of slotsBefore.values()) {
    if (previous.status === 'done') continue
    const slot = slots.find((candidate) => candidate.callId === previous.callId)
    if (slot?.status === 'done') endTool(toolSlot(slot), slot.entry)
    else if (slot === undefined) endTool(toolSlot(previous), resultOf(entries, previous.callId)?.id)
  }
  for (const slot of slots) {
    if (slot.status === 'done' && !slotsBefore.has(slot.callId)) endTool(toolSlot(slot), slot.entry)
  }

  const endNested = (slot: NestedSlot) => {
    const result = nestedResults.get(slot.taskId)
    nestedResults.delete(slot.taskId)
    events.push({
      type: 'tool_execution_end',
      ...callOf(slot),
      ...(result === undefined ? {} : { result }),
    })
  }
  const nestedMap = new Map(nestedNow.map((slot) => [slot.taskId, slot] as const))
  for (const previous of [...nestedBefore.values()].reverse()) {
    if (previous.status === 'done') continue
    const slot = nestedMap.get(previous.taskId)
    if (slot?.status === 'done' || slot === undefined) endNested(slot ?? previous)
  }
  for (const slot of [...nestedNow].reverse()) {
    if (slot.status === 'done' && !nestedBefore.has(slot.taskId)) endNested(slot)
  }

  let assistantAppended = false
  for (const entry of entries) {
    events.push(...toolEnds.filter((end) => end.entry === entry))
    const message = entry.model?.[0]
    if (message === undefined) {
      events.push({ type: 'entry_appended', entry })
      continue
    }
    const streamed =
      message.role === 'assistant' && partialBefore !== undefined && !assistantAppended
    if (message.role === 'assistant') assistantAppended = true
    if (!streamed) events.push({ type: 'message_start', message })
    events.push({ type: 'message_end', entry })
  }
  events.push(...toolEnds.filter((end) => end.entry === undefined))

  const compactionsBefore = was.live.compactions ?? []
  const compactions = now.live.compactions ?? []
  const failure = now.live.compactionFailure
  for (const { taskId, trigger } of compactionsBefore) {
    if (!compactions.some((status) => status.taskId === taskId)) {
      const error = failure?.taskId === taskId ? failure.error : undefined
      events.push({
        type: 'compaction_end',
        taskId,
        reason: trigger,
        ...(error === undefined ? {} : { error }),
      })
    }
  }

  let turnEnded = false
  for (const task of tasks.values()) {
    const status = task.state.status
    if (task.kind === 'pi.generation' && status === 'completing' && !held.has(task.id)) {
      held.add(task.id)
      turnEnded = true
    }
    if (status !== 'terminal') continue
    if (task.kind === 'pi.generation' && !held.delete(task.id)) turnEnded = true
    const outcome = task.state.outcome
    if (outcome !== undefined && (outcome.status === 'faulted' || outcome.status === 'orphaned')) {
      const message =
        outcome.status === 'faulted' ? (outcome.error?.message ?? '') : (outcome.reason ?? '')
      events.push({ type: 'task_failed', taskId: task.id, kind: task.kind, message })
    }
  }
  if (turnEnded) events.push({ type: 'turn_end' })

  const run = now.live.run
  const runBefore = was.live.run
  const runChanged = run?.inputs[0] !== runBefore?.inputs[0]
  if (runBefore !== undefined && runChanged)
    events.push({ type: 'run_end', inputs: runBefore.inputs })
  for (const record of submissions) events.push({ type: 'submission', record })
  if (now.inbox !== was.inbox) events.push({ type: 'inbox_update', items: queued(now.inbox) })
  if (now.agent !== was.agent) events.push({ type: 'agent_changed', agent: now.agent ?? {} })
  if (now.usage !== was.usage) events.push({ type: 'usage_changed', usage: now.usage })
  for (const { taskId, trigger, blocking } of compactions) {
    if (!compactionsBefore.some((status) => status.taskId === taskId)) {
      events.push({ type: 'compaction_start', taskId, reason: trigger, blocking })
    }
  }
  if (run !== undefined && runChanged) events.push({ type: 'run_start', inputs: run.inputs })
  if (
    run?.taskId !== undefined &&
    run.taskId !== runBefore?.taskId &&
    tasks.get(run.taskId)?.kind === 'pi.generation'
  ) {
    events.push({ type: 'turn_start' })
  }
  return events
}

const PARTIAL_PATH = ['docs', 'pi.live', 'generation', 'message'] as const

function argumentPath(value: readonly unknown[]) {
  return value.filter(
    (part): part is string | number => typeof part === 'string' || typeof part === 'number',
  )
}

function messageChanges(
  viewOps: readonly (readonly unknown[])[],
  message: AssistantMessage,
): AgentMessageChange[] {
  const changes: AgentMessageChange[] = []
  const whole = new Set<number>()
  for (const op of viewOps) {
    if (op[0] === 'r') {
      changes.push({ type: 'message', message })
      return changes
    }
    const path = op[1]
    if (!Array.isArray(path)) continue
    if (!startsWith(path, PARTIAL_PATH)) {
      if (startsWith(PARTIAL_PATH, path)) return [{ type: 'message', message }]
      continue
    }
    const rest = path.slice(PARTIAL_PATH.length)
    if (rest[0] === 'usage') continue
    if (rest[0] !== 'content') return [{ type: 'message', message }]
    const index = typeof op[2] === 'number' ? op[2] : 0
    if (rest.length === 1) {
      const payload = op[4]
      if (op[0] !== 'p' || op[3] !== 0 || !Array.isArray(payload)) {
        return [{ type: 'message', message }]
      }
      for (const [offset, raw] of payload.entries()) {
        if (!isAssistantBlock(raw)) return [{ type: 'message', message }]
        const type =
          raw.type === 'text'
            ? 'text_start'
            : raw.type === 'thinking'
              ? 'thinking_start'
              : 'toolcall_start'
        changes.push({ type, contentIndex: index + offset, block: raw })
      }
      continue
    }
    const contentIndex = rest[1]
    const field = rest[2]
    if (typeof contentIndex !== 'number' || typeof field !== 'string') {
      return [{ type: 'message', message }]
    }
    if (whole.has(contentIndex)) continue
    if (op[0] === 'a' && rest.length === 3 && (field === 'text' || field === 'thinking')) {
      if (typeof op[2] !== 'string') return [{ type: 'message', message }]
      changes.push({
        type: field === 'text' ? 'text_delta' : 'thinking_delta',
        contentIndex,
        delta: op[2],
      })
    } else if (op[0] === 'a' && field === 'arguments') {
      if (typeof op[2] !== 'string') return [{ type: 'message', message }]
      changes.push({
        type: 'toolcall_delta',
        contentIndex,
        path: argumentPath(rest.slice(3)),
        delta: op[2],
      })
    } else {
      whole.add(contentIndex)
      const block = message.content[contentIndex]
      if (block === undefined) return [{ type: 'message', message }]
      changes.push({ type: 'block', contentIndex, block })
    }
  }
  return changes
}

function resultOf(entries: readonly EntryRecord[], callId: string) {
  return entries.find((entry) => {
    const message = entry.model?.[0]
    return message?.role === 'toolResult' && message.toolCallId === callId
  })
}

type SlotOutput = {
  output?: string
  details?: JsonValue
  diagnostics?: readonly { severity: 'info' | 'warn' | 'error'; message: string }[]
}

function toolUpdate(
  viewOps: readonly (readonly unknown[])[],
  at: readonly (string | number)[],
  slot: SlotOutput,
  previous: SlotOutput | undefined,
) {
  const outputPath = ['docs', 'pi.live', ...at, 'output']
  let trimStart = 0
  let append = ''
  let set = false
  for (const op of viewOps) {
    if (op[0] === 'r') {
      set = true
      continue
    }
    const path = op[1]
    if (!Array.isArray(path) || !startsWith(path, outputPath)) continue
    if (op[0] === 't' && typeof op[2] === 'number') trimStart += op[2]
    else if (op[0] === 'a' && typeof op[2] === 'string') append += op[2]
    else if (op[0] === 's' || op[0] === 'p') set = true
  }
  let output: { trimStart?: number; append?: string } | { set: string } | undefined
  if (set || (slot.output !== previous?.output && trimStart === 0 && append === ''))
    output = { set: slot.output ?? '' }
  else if (trimStart > 0 || append !== '')
    output = {
      ...(trimStart > 0 ? { trimStart } : {}),
      ...(append === '' ? {} : { append }),
    }
  const update: {
    output?: { trimStart?: number; append?: string } | { set: string }
    details?: JsonValue
    diagnostics?: readonly { severity: 'info' | 'warn' | 'error'; message: string }[]
  } = {}
  if (output !== undefined) update.output = output
  if (slot.details !== previous?.details) update.details = slot.details ?? null
  if (slot.diagnostics !== previous?.diagnostics) update.diagnostics = slot.diagnostics ?? []
  return Object.keys(update).length === 0 ? undefined : update
}

function startsWith(path: readonly unknown[], prefix: readonly unknown[]) {
  return prefix.every((segment, index) => path[index] === segment)
}

export async function readSnapshot(harness: Harness, context: Context): Promise<SnapshotEvent> {
  const conversation = await harness.root(context)
  const watch = await conversation.watch(context)
  try {
    return snapshotOf(watch.value)
  } finally {
    await watch.stop()
  }
}
