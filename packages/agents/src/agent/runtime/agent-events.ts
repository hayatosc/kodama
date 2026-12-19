import * as v from 'valibot'
import type { Context } from '@earendil-works/chord/context'
import type { JsonValue } from '@earendil-works/chord/json'
import {
  NestedCallDoc,
  type CommitChange,
  type CommitPublication,
  type ConversationId,
  type ConversationView,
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
import type {
  AgentCompactionStatus,
  AgentEvent,
  AgentMessageChange,
  AgentNestedToolSlot,
  AgentToolSlot,
  SnapshotEvent,
} from '../../protocol.ts'
export type { SnapshotEvent } from '../../protocol.ts'

declare module '@earendil-works/pi-durable' {
  interface Session {
    followCommits(listener: (publication: CommitPublication, context: Context) => void): () => void
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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
    entries: view.entries,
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

const MOUNTED_DOCUMENT_KINDS = new Set([
  'pi.agent',
  'pi.live',
  'pi.inbox',
  'pi.provider',
  'pi.usage',
])

function changesView(conversationId: ConversationId, changes: readonly CommitChange[]) {
  return changes.some((change) => {
    if (change.type === 'entry' && change.value.conversationId === conversationId) return true
    return (
      change.type === 'document' &&
      (change.kind === 'change' || change.kind === 'retire') &&
      change.conversationId === conversationId &&
      change.record.key === undefined &&
      MOUNTED_DOCUMENT_KINDS.has(change.record.kind)
    )
  })
}

export async function watchEvents(
  harness: Harness,
  conversationId: ConversationId,
  context: Context,
): Promise<AgentEventStream> {
  const held = new Set<TaskId>()
  for (const task of (await harness.inspect(context)).tasks) {
    if (task.record.kind === 'pi.generation' && task.record.state.status === 'completing')
      held.add(task.record.id)
  }
  const nestedResults = new Map<TaskId, JsonObject>()
  let current: ConversationView | undefined
  const queuedViews: WatchCall<ConversationView>[] = []
  const queuedPublications: { publication: CommitPublication; context: Context }[] = []
  let ready = false
  let terminal: WatchEnd | undefined
  let detach = () => {}
  let finishClosed: (end: WatchEnd) => void = () => {}
  const closed = new Promise<WatchEnd>((resolve) => {
    finishClosed = resolve
  })
  let listener: ((events: readonly AgentEvent[], context: Context) => Promise<void>) | undefined
  const queue: { events: readonly AgentEvent[]; context: Context }[] = []
  let pumping = false

  const stopWatch = () => {
    if (terminal) return
    terminal = { kind: 'stopped' }
    detach()
    finishClosed(terminal)
  }
  const finish = (end: WatchEnd) => {
    if (terminal) return
    terminal = end
    detach()
    finishClosed(end)
  }
  const pump = async () => {
    if (pumping || listener === undefined) return
    pumping = true
    try {
      while (!terminal && queue.length > 0) {
        const item = queue.shift()
        if (!item) break
        try {
          await listener(item.events, item.context)
        } catch (error) {
          finish({
            kind: 'listener_error',
            error: error instanceof Error ? error : new Error(String(error)),
          })
        }
      }
    } finally {
      pumping = false
    }
  }
  const emit = (events: readonly AgentEvent[], eventContext: Context) => {
    if (terminal || events.length === 0) return
    queue.push({ events, context: eventContext })
    void pump()
  }
  const handlePublication = (publication: CommitPublication, eventContext: Context) => {
    if (current === undefined || terminal) return
    const needsView = changesView(conversationId, publication.changes)
    const view = needsView ? queuedViews.shift() : undefined
    const before = current
    if (view?.kind === 'value') current = view.value
    const after = current
    emit(
      translate(
        conversationId,
        before,
        after,
        view?.kind === 'value' ? view.ops : [],
        publication,
        held,
        nestedResults,
      ),
      eventContext,
    )
  }

  const detachFollow = harness.followCommits((publication, commitContext) => {
    if (!ready) {
      queuedPublications.push({ publication, context: commitContext })
      return
    }
    handlePublication(publication, commitContext)
  })
  let observation: Awaited<ReturnType<Harness['observeConversation']>>
  try {
    observation = await harness.observeConversation(
      conversationId,
      {
        advance(call) {
          if (call.kind !== 'value') return
          if (!ready) queuedViews.push(call)
          else queuedViews.push(call)
        },
        end(end) {
          if (end.kind === 'failed') finish({ kind: 'failed', error: end.error })
          else if (end.kind === 'listener_error') finish(end)
          else finish({ kind: 'ended' })
        },
      },
      context,
    )
  } catch (error) {
    detachFollow()
    throw error
  }
  detach = () => {
    observation.detach()
    detachFollow()
  }
  current = observation.value
  const snapshot = snapshotOf(current)
  ready = true
  queuedViews.length = 0
  queuedPublications.length = 0
  if (terminal) detach()

  return {
    snapshot,
    start(nextListener) {
      listener = nextListener
      void pump()
    },
    async stop() {
      stopWatch()
      return terminal ?? { kind: 'stopped' }
    },
    closed,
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
  publication: CommitPublication | undefined,
  held: Set<TaskId>,
  nestedResults: Map<TaskId, JsonObject>,
): AgentEvent[] {
  const entries: EntryRecord[] = []
  const tasks = new Map<TaskId, TaskChange>()
  const submissions: Extract<AgentEvent, { type: 'submission' }>['record'][] = []
  for (const change of publication?.changes ?? []) {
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

export function snapshotOfView(view: ConversationView): SnapshotEvent {
  return snapshotOf(view)
}
