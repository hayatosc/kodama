/**
 * One agent's conversation and run as the screen shows them, folded from the events of
 * `AgentService.subscribe` (Pi's `AgentEvent`). A `snapshot` replaces the state at any point;
 * every other event changes it. The functions are pure: the caller passes the time.
 *
 * @see docs/agents.md — Events
 * @module
 */

import { isRecord } from '#shared/lib/record.js'
import type { AgentLook, AgentPose } from '#entities/agent/index.js'
import type { ToolCallState } from '#entities/message/index.js'
import type { AgentEvent } from '@kodama/agents/protocol'

type EntryRecord = Extract<AgentEvent, { type: 'entry_appended' }>['entry']
type SnapshotEvent = Extract<AgentEvent, { type: 'snapshot' }>
type MessageChange = Extract<AgentEvent, { type: 'message_update' }>['changes'][number]
type Block = Extract<MessageChange, { type: 'block' }>['block']
// Non-text blocks still occupy an index in the provider's partial message.
type DraftBlock = { type: 'text' | 'thinking'; text: string } | undefined
type ToolArgs = Extract<AgentEvent, { type: 'tool_execution_start' }>['args']

/** One thing in the conversation, keyed for the list. */
export type TurnItem =
  | { kind: 'user'; key: string; text: string }
  | { kind: 'peer'; key: string; senderAgentId: string; hop: number; text: string }
  | { kind: 'scheduled'; key: string; nominalAt: number }
  | { kind: 'event'; key: string; source: string; count: number }
  | { kind: 'thinking'; key: string; text: string }
  | { kind: 'assistant'; key: string; text: string }
  | { kind: 'attempt-error'; key: string; detail: string }
  | { kind: 'failed'; key: string; detail: string }
  | { kind: 'tool'; key: string; toolCallId: string; name: string; args: ToolArgs }

/** How a tool call stands, from its events and its result entry. */
type ToolProgress = {
  state: ToolCallState
  /** The result's text, once it has one. */
  result: string
  /** When it started by the caller's clock, while it runs. */
  startedAt?: number
  /** The running slot’s name, even when its assistant entry is absent. */
  toolName?: string
  resultEntryId?: number
  durationMs: number
}

/** How the last submission ended, as far as the avatar cares. */
export type Outcome = { status: 'done' } | { status: 'unanswered'; reason: string }

/** A pose held for a moment after an event, such as `happy` after a tool returns. */
type Flash = { look: Omit<AgentLook, 'color'>; until: number }

/** One agent's live state. */
export type AgentLive = {
  /** Whether a snapshot has been applied; before that the transcript is still loading. */
  loaded: boolean
  items: (TurnItem & { entryId: number })[]
  headId?: number
  /** Progress by assistant block key, or an unbound slot key when its entry is absent. */
  tools: Record<string, ToolProgress>
  /** The assistant message being generated, until `message_end` commits it. */
  draft: DraftBlock[] | undefined
  running: boolean
  /** Admitted inputs, in admission order, not execution order. */
  inbox: SnapshotEvent['inbox']
  outcome: Outcome | undefined
  flash: Flash | undefined
}

/** The state before any event. */
export function emptyLive(): AgentLive {
  return {
    loaded: false,
    items: [],
    tools: {},
    draft: undefined,
    running: false,
    inbox: [],
    outcome: undefined,
    flash: undefined,
  }
}

/** Text blocks of message content, joined; a string stays as it is. */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .flatMap((block) =>
      isRecord(block) && block['type'] === 'text' && typeof block['text'] === 'string'
        ? [block['text']]
        : [],
    )
    .join('\n')
}

/** A string value, or empty for anything else. */
function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** The first message of an entry, if it has one. */
function firstMessage(entry: EntryRecord): Record<string, unknown> | undefined {
  const message: unknown = entry.model?.[0]
  return isRecord(message) ? message : undefined
}

/** A number field of an entry's data. */
function dataNumber(entry: EntryRecord, key: string): number {
  const value = isRecord(entry.data) ? entry.data[key] : undefined
  return typeof value === 'number' ? value : 0
}

/** A string field of an entry's data. */
function dataString(entry: EntryRecord, key: string): string {
  const value = isRecord(entry.data) ? entry.data[key] : undefined
  return typeof value === 'string' ? value : ''
}

/** The conversation items an entry adds; bookkeeping entries add none. */
function itemsOf(entry: EntryRecord): TurnItem[] {
  const key = `e${entry.id}`
  const message = firstMessage(entry)
  switch (entry.kind) {
    case 'kodama.operator-message':
    case 'pi.user':
      return [{ kind: 'user', key, text: textOf(message?.['content']) }]
    case 'kodama.agent-message':
      return [
        {
          kind: 'peer',
          key,
          senderAgentId: dataString(entry, 'senderAgentId'),
          hop: dataNumber(entry, 'hop'),
          text: textOf(message?.['content']),
        },
      ]
    case 'kodama.scheduled-message':
      return [{ kind: 'scheduled', key, nominalAt: dataNumber(entry, 'nominalAt') }]
    case 'kodama.event-message':
      return [
        {
          kind: 'event',
          key,
          source: dataString(entry, 'source'),
          count: dataNumber(entry, 'count'),
        },
      ]
    case 'pi.assistant': {
      const content: unknown = message?.['content']
      if (!Array.isArray(content)) return []
      // An aborted partial reply is not an answer: the operator stopped the run, so
      // neither its text nor thinking blocks commit (live via message_end or from a
      // snapshot after reload). The user entry stays; nothing else is rendered.
      if (message?.['stopReason'] === 'aborted') return []
      // An attempt may be retried. Only a submission receipt proves the run went unanswered.
      const failure: TurnItem[] =
        message?.['stopReason'] === 'error'
          ? [
              {
                kind: 'attempt-error',
                key: `${key}.error`,
                detail: stringOf(message['errorMessage']),
              },
            ]
          : []
      const blocks = content.flatMap((block, index): TurnItem[] => {
        if (!isRecord(block)) return []
        const blockKey = `${key}.${index}`
        if (block['type'] === 'thinking' && typeof block['thinking'] === 'string') {
          return [{ kind: 'thinking', key: blockKey, text: block['thinking'] }]
        }
        if (block['type'] === 'text' && typeof block['text'] === 'string') {
          return [{ kind: 'assistant', key: blockKey, text: block['text'] }]
        }
        if (
          block['type'] === 'toolCall' &&
          typeof block['id'] === 'string' &&
          typeof block['name'] === 'string' &&
          isRecord(block['arguments'])
        ) {
          return [
            {
              kind: 'tool',
              key: blockKey,
              toolCallId: block['id'],
              name: block['name'],
              args: argsOf(block['arguments']),
            },
          ]
        }
        return []
      })
      return [...blocks, ...failure]
    }
    default:
      return []
  }
}

type JsonValue = ToolArgs[string]

/** A value checked to be JSON, or undefined for anything JSON cannot hold. */
function jsonOf(value: unknown): JsonValue | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (Array.isArray(value)) {
    // Keep nulls and nested arrays; drop only what JSON cannot hold.
    return value.map(jsonOf).filter((item) => item !== undefined)
  }
  if (isRecord(value)) return argsOf(value)
  return undefined
}

/** Arguments a tool call block carries, checked to be JSON values. */
function argsOf(value: Record<string, unknown>): ToolArgs {
  const args: ToolArgs = {}
  for (const [name, item] of Object.entries(value)) {
    const json = jsonOf(item)
    if (json !== undefined) args[name] = json
  }
  return args
}

/** A tool result entry's call ID, text, error flag, and duration. */
function toolResultOf(
  entry: EntryRecord,
):
  | { toolCallId: string; result: string; error: boolean; durationMs: number | undefined }
  | undefined {
  const message = firstMessage(entry)
  if (entry.kind !== 'pi.tool-result' || typeof message?.['toolCallId'] !== 'string') return
  const durationMs = message['durationMs']
  return {
    toolCallId: message['toolCallId'],
    result: textOf(message['content']),
    error: message['isError'] === true,
    durationMs: typeof durationMs === 'number' ? durationMs : undefined,
  }
}

/** A result belongs to the matching block preceding it, even when replayed after a newer call. */
function toolKey(live: AgentLive, callId: string, beforeEntryId = Infinity): string {
  const item = live.items.findLast(
    (item) => item.kind === 'tool' && item.toolCallId === callId && item.entryId < beforeEntryId,
  )
  return item?.key ?? `slot:${callId}`
}

/** Adds an entry's items, once: an entry can come by `message_end` and `entry_appended`. */
function append(
  live: AgentLive,
  entry: EntryRecord,
  at: number,
  pending = false,
  observed = live.tools,
): AgentLive {
  if (entry.head !== undefined) {
    if (live.headId === entry.id) return live
    const head = entry.head
    const items = live.items.filter((item) => item.entryId !== live.headId && item.entryId >= head)
    const calls = new Set(items.flatMap((item) => (item.kind === 'tool' ? [item.key] : [])))
    live = {
      ...live,
      headId: entry.id,
      items,
      flash: undefined,
      outcome: undefined,
      tools: Object.fromEntries(Object.entries(live.tools).filter(([key]) => calls.has(key))),
    }
  }
  const result = toolResultOf(entry)
  if (result) {
    const key = toolKey(live, result.toolCallId, entry.id)
    const before = live.tools[key]
    // A retained result without its call does not describe a current unbound slot.
    if (!before && key.startsWith('slot:')) return live
    const prior = observed[key]
    return {
      ...live,
      tools: {
        ...live.tools,
        [key]: {
          state: result.error ? 'error' : 'done',
          resultEntryId: entry.id,
          result: result.result,
          // A repeated delivery without a duration keeps the one already recorded.
          durationMs:
            result.durationMs ??
            (prior?.resultEntryId === entry.id ? prior.durationMs : undefined) ??
            (before?.startedAt === undefined ? 0 : at - before.startedAt),
        },
      },
    }
  }
  if (live.items.some((item) => item.entryId === entry.id)) return live
  const added = itemsOf(entry).map((item) => ({ ...item, entryId: entry.id }))
  return {
    ...live,
    items: entry.head === undefined ? [...live.items, ...added] : [...added, ...live.items],
    tools: pending
      ? {
          ...Object.fromEntries(
            added.flatMap((item) =>
              item.kind === 'tool'
                ? [[item.key, { state: 'pending' as const, result: '', durationMs: 0 }]]
                : [],
            ),
          ),
          ...live.tools,
        }
      : live.tools,
  }
}

/** The state a snapshot describes, replacing everything before it. */
function fromSnapshot(event: SnapshotEvent, at: number, previous: AgentLive): AgentLive {
  let live: AgentLive = {
    ...emptyLive(),
    loaded: true,
    running: event.run !== undefined,
    inbox: event.inbox,
  }
  for (const entry of event.entries) live = append(live, entry, at, false, previous.tools)
  // The calls of the current round still running; finished ones have their result entry above.
  for (const slot of event.tools) {
    const key = toolKey(live, slot.callId)
    if (slot.status === 'done' || live.tools[key]) continue
    const prior = previous.tools[key]
    live = {
      ...live,
      tools: {
        ...live.tools,
        [key]: {
          state: slot.status,
          result: '',
          ...(slot.status === 'running'
            ? {
                toolName: slot.name,
                startedAt:
                  prior?.state === 'running' && prior.toolName === slot.name
                    ? (prior.startedAt ?? at)
                    : at,
              }
            : {}),
          durationMs: 0,
        },
      },
    }
  }
  for (const item of live.items) {
    if (item.kind === 'tool' && !live.tools[item.key])
      live.tools[item.key] = { state: 'error', result: '', durationMs: 0 }
  }
  // A replacement snapshot has no receipts. Keep only confirmations this tab actually saw
  // for entries still in the transcript; a cold snapshot cannot establish a terminal outcome.
  const confirmed = new Set(
    previous.items.filter((item) => item.kind === 'failed').map((item) => item.entryId),
  )
  live.items = live.items.map((item) =>
    item.kind === 'attempt-error' && confirmed.has(item.entryId)
      ? { ...item, kind: 'failed' }
      : item,
  )
  if (!live.running && live.items.at(-1)?.kind === 'failed')
    live.outcome = { status: 'unanswered', reason: 'model_error' }
  const partial = event.generation?.message
  if (partial) live.draft = partial.content.map(draftBlock)
  return live
}

function draftBlock(block: Block): DraftBlock {
  if (block.type === 'thinking') return { type: 'thinking', text: block.thinking }
  if (block.type === 'text') return { type: 'text', text: block.text }
  return undefined
}

/** Apply Pi's positional edits to a private copy of the visible partial. */
function updateDraft(before: DraftBlock[], changes: readonly MessageChange[]): DraftBlock[] {
  let draft = [...before]
  for (const change of changes) {
    if (change.type === 'message') draft = change.message.content.map(draftBlock)
    else if (change.type === 'block') draft[change.contentIndex] = draftBlock(change.block)
    else if (change.type === 'text_delta' || change.type === 'thinking_delta') {
      const type = change.type === 'text_delta' ? 'text' : 'thinking'
      draft[change.contentIndex] = {
        type,
        text: (draft[change.contentIndex]?.text ?? '') + change.delta,
      }
    } else if ('block' in change) draft.splice(change.contentIndex, 0, draftBlock(change.block))
  }
  return draft
}

function resultField(text: string, key: string): unknown {
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) ? value[key] : undefined
  } catch {
    return undefined
  }
}

/** The recipient recorded at admission, independent of later slug changes. */
export function contactRecipient(text: string): string | undefined {
  const id = resultField(text, 'agentId')
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

/** Only a successful answered contact has a reply to animate back from its bound recipient. */
export function answeringRecipient(entry: EntryRecord): string | undefined {
  const result = toolResultOf(entry)
  return result && !result.error && resultField(result.result, 'status') === 'answered'
    ? contactRecipient(result.result)
    : undefined
}

/** A contact result's recorded outcome, not the success of the tool invocation itself. */
export function contactOutcome(text: string): string | undefined {
  switch (resultField(text, 'status')) {
    case 'deferred':
      return '承認待ち'
    case 'answered':
      return '返信あり'
    case 'pending':
      return '返信待ち'
    case 'unanswered':
      return '返信なし'
    case 'cancelled':
      return '取り消し'
    case 'expired':
      return '期限切れ'
    case 'failed':
      return '連絡失敗'
    default:
      return undefined
  }
}

/**
 * Whether an event may change the agent's pending approvals: a tool call deferred for approval,
 * a resumed approval's message, or a snapshot that may stand for events this screen missed.
 */
export function changesApprovals(event: AgentEvent): boolean {
  if (event.type === 'snapshot') return true
  if (
    event.type !== 'message_end' &&
    event.type !== 'entry_appended' &&
    event.type !== 'tool_execution_end'
  )
    return false
  const entry = event.entry
  if (!entry) return false
  if (entry.kind === 'kodama.event-message') return dataString(entry, 'source') === 'approval'
  const result = toolResultOf(entry)
  return result !== undefined && resultField(result.result, 'status') === 'deferred'
}

/** How long a passing pose such as `happy` stays, in milliseconds. */
export const FLASH_MS = 1200

/**
 * The state after one event at `at` (the caller's clock).
 *
 * @remarks
 * Events this screen does not draw, such as `usage_changed`, leave the state as it is.
 */
export function applyEvent(live: AgentLive, event: AgentEvent, at: number): AgentLive {
  switch (event.type) {
    case 'snapshot':
      return fromSnapshot(event, at, live)
    case 'run_start':
      return {
        ...live,
        running: true,
        outcome: undefined,
        flash: !live.running && live.flash?.look.pose === 'stretch' ? live.flash : undefined,
      }
    case 'run_end':
      return {
        ...live,
        running: false,
        draft: undefined,
        tools: Object.fromEntries(
          Object.entries(live.tools).map(([id, progress]) => [
            id,
            progress.state === 'pending' || progress.state === 'running'
              ? { ...progress, state: 'error' }
              : progress,
          ]),
        ),
      }
    case 'message_start':
      return event.message.role === 'assistant'
        ? { ...live, draft: event.message.content.map(draftBlock) }
        : live
    case 'message_update':
      return {
        ...live,
        draft: updateDraft(live.draft ?? [], event.changes),
      }
    case 'message_end':
    case 'entry_appended': {
      const next =
        event.type === 'message_end'
          ? { ...append(live, event.entry, at, live.running), draft: undefined }
          : append(live, event.entry, at)
      return event.entry.kind === 'kodama.scheduled-message'
        ? { ...next, flash: { look: { pose: 'stretch' }, until: at + FLASH_MS } }
        : next
    }
    case 'tool_execution_start':
      return {
        ...live,
        tools: {
          ...live.tools,
          [toolKey(live, event.toolCallId)]: {
            state: 'running',
            result: '',
            toolName: event.toolName,
            startedAt: at,
            durationMs: 0,
          },
        },
      }
    case 'tool_execution_end': {
      if (event.entry) {
        return {
          ...append(live, event.entry, at),
          flash: { look: { pose: 'happy' }, until: at + FLASH_MS },
        }
      }
      const key = toolKey(live, event.toolCallId)
      // No result entry: the tool task faulted or was orphaned, which is nothing to be happy about.
      return {
        ...live,
        tools: {
          ...live.tools,
          [key]: {
            state: 'error',
            result: '',
            durationMs: at - (live.tools[key]?.startedAt ?? at),
          },
        },
      }
    }
    case 'inbox_update':
      return { ...live, inbox: event.items }
    case 'submission': {
      const record = event.record
      // placed/terminal receipts can reach the UI before the corresponding inbox_update.
      if (record.status !== 'queued' && live.inbox.some(({ id }) => id === record.id))
        live = { ...live, inbox: live.inbox.filter(({ id }) => id !== record.id) }
      if (record.type !== 'input') return live
      if (record.status === 'done') {
        return {
          ...live,
          outcome: { status: 'done' },
          flash: { look: { pose: 'happy' }, until: at + FLASH_MS },
        }
      }
      if (record.status === 'unanswered') {
        const outcome: Outcome = { status: 'unanswered', reason: record.reason }
        const last = live.items.at(-1)
        if (record.reason === 'model_error' && last?.kind === 'attempt-error')
          return {
            ...live,
            outcome,
            items: [...live.items.slice(0, -1), { ...last, kind: 'failed' }],
          }
        return record.reason === 'aborted'
          ? {
              ...live,
              outcome,
              flash: { look: { pose: 'surprised', mark: '!', prop: null }, until: at + FLASH_MS },
            }
          : { ...live, outcome }
      }
      return live
    }
    default:
      return live
  }
}

/** Reasons a submission goes unanswered because something broke, not because it was cut short. */
const FAILURES = new Set(['model_error', 'no_model', 'faulted', 'missing_result', 'missing_task'])

/** Whether the last submission failed. */
export function failed(live: AgentLive): boolean {
  return live.outcome?.status === 'unanswered' && FAILURES.has(live.outcome.reason)
}

/** The key of the oldest running tool. */
function runningTool(live: AgentLive): string | undefined {
  return Object.entries(live.tools).find(([, tool]) => tool.state === 'running')?.[0]
}

/**
 * What the avatar draws now: a running tool
 * (the letter for `contact_agent`), then writing, then a passing pose, then how the last
 * submission ended, then `rest` (`idle`, or `sleep` for an agent waiting on its schedule).
 */
export function lookOf(
  live: AgentLive,
  at: number,
  rest: AgentPose = 'idle',
): Omit<AgentLook, 'color'> {
  if (live.running) {
    const tool = runningTool(live)
    if (tool !== undefined) {
      return live.tools[tool]?.toolName === 'contact_agent'
        ? { pose: 'idle', prop: 'letter' }
        : { pose: 'work' }
    }
    if (live.draft?.some((block) => block?.text)) return { pose: 'write' }
  }
  if (live.flash && live.flash.until > at) return live.flash.look
  if (live.running) return { pose: 'idle' }
  if (failed(live)) return { pose: 'error' }
  if (live.outcome?.status === 'unanswered' && live.outcome.reason !== 'aborted') {
    return { pose: 'tilt', mark: '?' }
  }
  return { pose: rest }
}

/**
 * One line on what the agent is doing now, for its row and app bar; undefined when idle.
 *
 * @param nameOf - The name to write for a `contact_agent` target (a UUID, slug, or prefix).
 */
export function activityOf(
  live: AgentLive,
  nameOf: (target: string) => string = (target) => target,
): string | undefined {
  if (!live.running) return failed(live) ? '応答できませんでした' : undefined
  const tool = runningTool(live)
  if (tool !== undefined) {
    const call = live.items.find((item) => item.key === tool)
    if (call?.kind !== 'tool') return 'ツールを実行中'
    const target = call.args['target']
    if (call.name === 'contact_agent' && typeof target === 'string')
      return `${nameOf(target)} の返信待ち`
    return `${call.name} を実行中`
  }
  if (live.draft?.some((block) => block?.type === 'text' && block.text))
    return '返答を作成しています'
  const thinking = live.draft
    ?.findLast((block) => block?.type === 'thinking' && block.text)
    ?.text.trim()
    .split('\n')
    .at(-1)
  return thinking || '考えています'
}

/**
 * What the conversation shows while a run has not yet put text, thinking, or a tool on screen.
 * `pill` is a fresh 「考えています」; `typing` keeps the dots on the latest committed thought.
 * A reply that has already committed stays quiet while the run settles, unless `awaitingEcho`
 * means the operator's message is still only on screen as an optimistic override.
 */
export function workingCue(live: AgentLive, awaitingEcho = false): 'none' | 'pill' | 'typing' {
  if (!live.running) return 'none'
  if (live.draft?.some((block) => block?.text)) return 'none'
  if (
    Object.values(live.tools).some((tool) => tool.state === 'running' || tool.state === 'pending')
  )
    return 'none'
  const last = live.items.at(-1)
  if (last?.kind === 'thinking' && !awaitingEcho) return 'typing'
  if (
    !awaitingEcho &&
    (last?.kind === 'assistant' || last?.kind === 'failed' || last?.kind === 'attempt-error')
  )
    return 'none'
  return 'pill'
}

/** A send shown before its transcript entry or queue row exists. */
export type OptimisticSend = {
  requestId: string
  agentId: string
  text: string
  whenBusy: 'steer' | 'followUp'
  phase: 'sending' | 'failed'
  /** User-item keys already in the transcript when the send started. */
  seenKeys: readonly string[]
  submissionId?: number
  /** The inbox listed this submission. Once that row leaves, the follow-up has been taken. */
  seenQueued?: boolean
  /**
   * Created in this document. Not stored. A refresh must not treat it as still in flight:
   * only a snapshot or the queue can account for it.
   */
  session?: boolean
}

/** Keys of the operator's committed messages, in order. */
export function userItemKeys(items: readonly { kind: string; key: string }[]): string[] {
  return items.flatMap((item) => (item.kind === 'user' ? [item.key] : []))
}

/**
 * Steer sends still waiting for their transcript entry. Each new user item consumes the oldest
 * unmatched send with the same text, and never a message that was already on screen.
 */
export function pendingEchoes<T extends OptimisticSend>(
  items: readonly { kind: string; key: string; text?: string }[],
  echoes: readonly T[],
): T[] {
  const used = new Set<string>()
  const consumed = new Set<string>()
  for (const echo of echoes) {
    if (echo.whenBusy !== 'steer') continue
    const seen = new Set(echo.seenKeys)
    const match = items.find(
      (item) =>
        item.kind === 'user' &&
        item.text === echo.text &&
        !seen.has(item.key) &&
        !used.has(item.key),
    )
    if (match) {
      used.add(match.key)
      consumed.add(echo.requestId)
    }
  }
  return echoes.filter((echo) => echo.whenBusy === 'steer' && !consumed.has(echo.requestId))
}

/** Request ids whose text now has a user entry that was not on screen when they were sent. */
export function landedRequestIds(
  items: readonly { kind: string; key: string; text?: string }[],
  echoes: readonly OptimisticSend[],
): Set<string> {
  const used = new Set<string>()
  const consumed = new Set<string>()
  for (const echo of echoes) {
    const seen = new Set(echo.seenKeys)
    const match = items.find(
      (item) =>
        item.kind === 'user' &&
        item.text === echo.text &&
        !seen.has(item.key) &&
        !used.has(item.key),
    )
    if (!match) continue
    used.add(match.key)
    consumed.add(echo.requestId)
  }
  return consumed
}

/**
 * Follow-ups still waiting to appear in the queue. One the server has queued is the server's row.
 * One that was queued and then left, or whose user entry has landed, does not come back.
 */
export function pendingFollowUps<T extends OptimisticSend>(
  queue: readonly { submissionId: number }[],
  echoes: readonly T[],
  items: readonly { kind: string; key: string; text?: string }[] = [],
): T[] {
  const ids = new Set(queue.map((item) => item.submissionId))
  const landed = landedRequestIds(items, echoes)
  return echoes.filter(
    (echo) =>
      echo.whenBusy === 'followUp' &&
      echo.phase === 'sending' &&
      !echo.seenQueued &&
      !landed.has(echo.requestId) &&
      (echo.submissionId === undefined || !ids.has(echo.submissionId)),
  )
}

/** Keys of committed assistant replies, stable while a draft streams. */
export function assistantReplyKeys(items: readonly { kind: string; key: string }[]): string {
  let mark = ''
  for (const item of items) if (item.kind === 'assistant') mark += `${item.key}\n`
  return mark
}

/** One announcement for a committed reply: the first line, cut so a stream is not read aloud. */
export function replyAnnouncement(text: string): string {
  const line =
    text
      .trim()
      .split('\n')
      .find((row) => row.trim()) ?? ''
  return line ? `応答が届きました。${Array.from(line).slice(0, 80).join('')}` : '応答が届きました'
}

/**
 * Sends still worth keeping for one agent. A steer or follow-up leaves once its user entry
 * exists. A follow-up that was seen in the inbox leaves once that row is gone, instead of
 * returning as a queue row. A failed send stays until it lands or the operator drops it.
 */
export function settleSends(
  sends: readonly OptimisticSend[],
  agentId: string | undefined,
  items: readonly { kind: string; key: string; text?: string }[],
  queue: readonly { submissionId: number }[],
): OptimisticSend[] {
  if (!agentId) return [...sends]
  const queued = new Set(queue.map((item) => item.submissionId))
  const landed = landedRequestIds(
    items,
    sends.filter((send) => send.agentId === agentId),
  )
  return sends.flatMap((send) => {
    if (send.agentId !== agentId) return [send]
    if (landed.has(send.requestId)) return []
    if (send.phase === 'failed') return [send]
    if (send.whenBusy === 'followUp' && send.submissionId !== undefined) {
      const inQueue = queued.has(send.submissionId)
      if (inQueue) return [send.seenQueued ? send : { ...send, seenQueued: true }]
      if (send.seenQueued) return []
    }
    return [send]
  })
}

/**
 * Restored sends the first snapshot and queue cannot explain. Ones created in this document stay
 * in flight. Anything else still `sending`, and neither queued nor written into the transcript,
 * becomes a retry instead of a bubble that stays on “sending”.
 */
export function reconcileRestored(
  sends: readonly OptimisticSend[],
  agentId: string | undefined,
  items: readonly { kind: string; key: string; text?: string }[],
  queue: readonly { submissionId: number }[],
): OptimisticSend[] {
  const settled = settleSends(sends, agentId, items, queue)
  if (!agentId) return settled
  const queued = new Set(queue.map((item) => item.submissionId))
  return settled.map((send) => {
    if (send.agentId !== agentId || send.phase !== 'sending' || send.session) return send
    const inQueue = send.submissionId !== undefined && queued.has(send.submissionId)
    if (inQueue) return send.seenQueued ? send : { ...send, seenQueued: true }
    return { ...send, phase: 'failed' }
  })
}
