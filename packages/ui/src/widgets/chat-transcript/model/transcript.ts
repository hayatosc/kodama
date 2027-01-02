import { isRecord } from '#shared/lib/record.js'
import { dataString, itemsOf, resultObject, toolResultOf } from './entries.js'
import type { AgentIdentity, AgentLook } from '#entities/agent/index.js'
import type { ToolCallState } from '#entities/message/index.js'
import type { EntryRecord, TurnItem } from './entries.js'
import type { outputArtifacts } from '@kodama/agents/events'
import type { AgentEvent, HistoryPage, MemoryReport } from '@kodama/agents/protocol'

type SnapshotEvent = Extract<AgentEvent, { type: 'snapshot' }>
type MessageChange = Extract<AgentEvent, { type: 'message_update' }>['changes'][number]
type Block = Extract<MessageChange, { type: 'block' }>['block']
type DraftBlock = { type: 'text' | 'thinking'; text: string } | undefined

type ToolProgress = {
  state: ToolCallState
  result: string
  startedAt?: number
  toolName?: string
  resultEntryId?: number
  artifacts?: ReturnType<typeof outputArtifacts>
  durationMs: number
}

export type Outcome =
  | { status: 'done' }
  | { status: 'unanswered'; reason: string; inputEntryId?: number }

type Flash = { look: Omit<AgentLook, keyof AgentIdentity>; until: number }

export type AgentLive = {
  loaded: boolean
  items: (TurnItem & { entryId: number })[]
  headId?: number
  /** The first entry kept by the latest compaction or reset. */
  keptFrom?: number
  /** The oldest entry held, while the conversation has earlier ones. */
  earlier?: number
  newestId?: number
  /** Results whose tool calls are among the earlier entries. */
  unmatched?: EntryRecord[]
  delivered?: number[]
  tools: Record<string, ToolProgress>
  draft: DraftBlock[] | undefined
  running: boolean
  inbox: SnapshotEvent['inbox']
  outcome: Outcome | undefined
  flash: Flash | undefined
}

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

export function memoryTranscript(
  reports: readonly MemoryReport[] | undefined,
  failed = false,
): AgentLive {
  const live = emptyLive()
  if (!reports) return { ...live, loaded: failed }
  live.loaded = true
  for (const report of reports) {
    const changes = [
      report.added && `記憶を${report.added}件追加`,
      report.updated && `記憶を${report.updated}件更新`,
      report.invalidated && `古い記憶を${report.invalidated}件無効化`,
      report.reprioritized && `重要度を${report.reprioritized}件調整`,
      report.skills && `スキルを${report.skills}件整理`,
      report.tasks && `タスクを${report.tasks}件整理`,
    ].filter(Boolean)
    if (changes.length)
      live.items.push({
        kind: 'assistant',
        key: report.day,
        entryId: live.items.length + 1,
        plain: true,
        text: `${report.day} の整理結果\n${changes.join('、')}しました。`,
      })
  }
  return live
}

function toolKey(live: AgentLive, callId: string, beforeEntryId = Infinity): string {
  const item = live.items.findLast(
    (item) => item.kind === 'tool' && item.toolCallId === callId && item.entryId < beforeEntryId,
  )
  return item?.key ?? `slot:${callId}`
}

function append(
  live: AgentLive,
  entry: EntryRecord,
  at: number,
  pending = false,
  observed = live.tools,
): AgentLive {
  if (entry.id > (live.newestId ?? -1)) live = { ...live, newestId: entry.id }
  if (entry.head !== undefined) {
    if (live.headId === entry.id) return live
    const head = entry.head
    if (live.earlier !== undefined && live.earlier <= head) {
      const { earlier: _earlier, unmatched: _unmatched, ...rest } = live
      live = rest
    }
    const items = live.items.filter((item) => item.entryId !== live.headId && item.entryId >= head)
    const calls = new Set(items.flatMap((item) => (item.kind === 'tool' ? [item.key] : [])))
    live = {
      ...live,
      headId: entry.id,
      keptFrom: head,
      items,
      flash: undefined,
      outcome: undefined,
      tools: Object.fromEntries(Object.entries(live.tools).filter(([key]) => calls.has(key))),
    }
  }
  if (entry.kind === 'kodama.outbox-dispatched' && isRecord(entry.data)) {
    const seq = entry.data.sequences
    if (Array.isArray(seq))
      return {
        ...live,
        delivered: [
          ...new Set([
            ...(live.delivered ?? []),
            ...seq.filter((id): id is number => typeof id === 'number'),
          ]),
        ],
      }
  }
  const result = toolResultOf(entry)
  if (result) {
    const key = toolKey(live, result.toolCallId, entry.id)
    const before = live.tools[key]
    if (key.startsWith('slot:')) {
      if (live.earlier !== undefined && !live.unmatched?.some(({ id }) => id === entry.id))
        live = { ...live, unmatched: [...(live.unmatched ?? []), entry] }
      if (!before) return live
    }
    const prior = observed[key]
    return {
      ...live,
      tools: {
        ...live.tools,
        [key]: {
          state: result.error ? 'error' : 'done',
          resultEntryId: entry.id,
          artifacts: result.artifacts,
          result: result.result,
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

function heldBefore(event: SnapshotEvent, previous: AgentLive): Partial<AgentLive> {
  const first = event.entries[0]?.id
  if (event.before === undefined || first === undefined) return {}
  // Entries are missing between the two when the one before the snapshot was never held.
  if (previous.newestId === undefined || previous.newestId < event.before) return { earlier: first }
  if (previous.earlier !== undefined && previous.earlier >= first) return { earlier: first }
  const items = previous.items.filter((item) => item.entryId < first)
  const unmatched = previous.unmatched?.filter((entry) => entry.id < first)
  return {
    items,
    ...(unmatched?.length ? { unmatched } : {}),
    tools: Object.fromEntries(
      items.flatMap((item) => {
        const tool = previous.tools[item.key]
        return tool?.state === 'done' || tool?.state === 'error' ? [[item.key, tool]] : []
      }),
    ),
    ...(previous.headId === undefined || previous.headId >= first
      ? {}
      : { headId: previous.headId, keptFrom: previous.keptFrom }),
    ...(previous.delivered === undefined ? {} : { delivered: previous.delivered }),
    ...(previous.earlier === undefined ? {} : { earlier: previous.earlier }),
  }
}

export function withEarlier(live: AgentLive, page: HistoryPage, at: number): AgentLive {
  const { earlier: _earlier, unmatched = [], ...held } = live
  const first = page.entries[0]?.id
  const { keptFrom = 0 } = live
  const earlier = page.earlier && first !== undefined && first > keptFrom ? { earlier: first } : {}
  let older: AgentLive = { ...emptyLive(), ...earlier }
  const kept = page.entries.filter((entry) => entry.id >= keptFrom)
  for (const entry of [...kept, ...unmatched]) older = append(older, entry, at)
  const isHead = (item: AgentLive['items'][number]) => item.entryId === live.headId
  const added = older.items.filter(
    (item) => live.headId === undefined || item.entryId !== older.headId,
  )
  const tools = { ...older.tools, ...live.tools }
  for (const item of added.toReversed()) {
    if (item.kind !== 'tool') continue
    const slot = `slot:${item.toolCallId}`
    const seen = tools[slot]
    const loaded = tools[item.key]
    if (!loaded || (seen && seen.resultEntryId === loaded.resultEntryId))
      tools[item.key] = seen ?? { state: 'error', result: '', durationMs: 0 }
    delete tools[slot]
  }
  const { headId, keptFrom: from } = live.headId === undefined ? older : live
  const delivered = [...new Set([...(older.delivered ?? []), ...(live.delivered ?? [])])]
  return {
    ...held,
    items: [...live.items.filter(isHead), ...added, ...live.items.filter((item) => !isHead(item))],
    tools,
    ...(older.unmatched === undefined ? {} : { unmatched: older.unmatched }),
    ...(headId === undefined ? {} : { headId }),
    ...(from === undefined ? {} : { keptFrom: from }),
    ...(delivered.length ? { delivered } : {}),
    ...earlier,
  }
}

function fromSnapshot(event: SnapshotEvent, at: number, previous: AgentLive): AgentLive {
  let live: AgentLive = {
    ...emptyLive(),
    ...heldBefore(event, previous),
    loaded: true,
    running: event.run !== undefined,
    inbox: event.inbox,
  }
  for (const entry of event.entries) live = append(live, entry, at, false, previous.tools)
  for (const slot of event.tools) {
    const key = toolKey(live, slot.callId)
    if (slot.status === 'done' || live.tools[key]) continue
    if (slot.status !== 'pending' && slot.status !== 'running') continue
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
  return result !== undefined && resultObject(result.result)?.status === 'deferred'
}

export const FLASH_MS = 1200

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
      const prior = live.tools[key]
      if (prior && prior.state !== 'pending' && prior.state !== 'running') return live
      return {
        ...live,
        tools: {
          ...live.tools,
          [key]: {
            state: 'error',
            result: '',
            durationMs: at - (prior?.startedAt ?? at),
          },
        },
      }
    }
    case 'inbox_update':
      return { ...live, inbox: event.items }
    case 'submission': {
      const record = event.record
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
        const outcome: Outcome = {
          status: 'unanswered',
          reason: record.reason,
          ...(record.entry === undefined ? {} : { inputEntryId: record.entry }),
        }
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

export * from './entries.js'
export * from './presentation.js'
export * from './status.js'
export * from './optimistic.js'
