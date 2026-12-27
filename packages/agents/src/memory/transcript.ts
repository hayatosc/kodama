import type { EntryRecord, EntryId, Harness } from '@earendil-works/pi-durable'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { ResetEntry, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import { isRecord } from '../lib/record.ts'
import { sliceCodePoints } from '../lib/slice-code-points.ts'
import { archivedEntryById, readArchivedText } from './archive/reader.ts'
import { entryRecordTime } from './archive/segment.ts'
import { prunedThrough } from '../agent/local-db/pruning.repository.ts'
import type { MemoryDb } from './store/db.ts'
import { nextArchivedSegment } from './store/archive.repository.ts'
import type { LocalDb } from '../agent/local-db/local.ts'
import type { AgentEvent, HistoryPage } from '../protocol.ts'

export const TOOL_RESULT_TEXT_LIMIT = 2_000

type EntryRole =
  | 'user'
  | 'peer'
  | 'event'
  | 'scheduled'
  | 'assistant'
  | 'tool'
  | 'summary'
  | 'other'

export interface EntryText {
  id: number
  role: EntryRole
  text: string
}

function contentText(content: unknown, limit: number | undefined): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (!isRecord(block)) continue
    if (block['type'] === 'text' && typeof block['text'] === 'string') parts.push(block['text'])
    if (block['type'] === 'toolCall' && typeof block['name'] === 'string') {
      parts.push(`[tool ${block['name']} ${JSON.stringify(block['arguments'] ?? {})}]`)
    }
  }
  const text = parts.join('\n')
  return limit === undefined ? text : sliceCodePoints(text, 0, limit)
}

function roleOf(kind: string): EntryRole {
  switch (kind) {
    case 'kodama.operator-message':
    case 'pi.user':
      return 'user'
    case 'kodama.agent-message':
      return 'peer'
    case 'kodama.event-message':
      return 'event'
    case 'kodama.scheduled-message':
      return 'scheduled'
    case 'pi.assistant':
      return 'assistant'
    case 'pi.tool-result':
      return 'tool'
    case 'pi.compaction':
      return 'summary'
    default:
      return 'other'
  }
}

export function entryText(entry: EntryRecord): EntryText | undefined {
  const role = roleOf(entry.kind)
  if (role === 'other' || entry.model === undefined) return undefined
  const limit = role === 'tool' ? TOOL_RESULT_TEXT_LIMIT : undefined
  const text = entry.model
    .map((message: unknown) => (isRecord(message) ? contentText(message['content'], limit) : ''))
    .filter((part) => part.length > 0)
    .join('\n')
  return text.length === 0 ? undefined : { id: entry.id, role, text }
}

const context = BACKGROUND_CONTEXT
const PAGE_LIMIT = 200

export interface EntryPage {
  entries: EntryText[]
  through: number
  end: boolean
}

interface EntrySources {
  agentId: string
  harness: () => Promise<Harness>
  local: () => Promise<LocalDb>
  db: MemoryDb
  archive: R2Bucket
}

function isEntryId(value: number): value is EntryId {
  return Number.isSafeInteger(value) && value >= 0
}

export async function readEntries(
  sources: EntrySources,
  request: { after: number; limit: number; throughEntry?: number },
): Promise<EntryPage> {
  const limit = Math.min(Math.max(1, request.limit), PAGE_LIMIT)
  const first = request.after + 1
  if (!isEntryId(first)) throw new TypeError('after must be an entry ID')
  const pruned = prunedThrough(await sources.local())
  if (first <= pruned) {
    const page = await readArchived(sources, request.after, limit, pruned)
    return {
      ...page,
      entries: page.entries.filter(
        (entry) => request.throughEntry === undefined || entry.id <= request.throughEntry,
      ),
      through: Math.min(page.through, request.throughEntry ?? Infinity),
      end: page.end || (request.throughEntry !== undefined && page.through >= request.throughEntry),
    }
  }
  const harness = await sources.harness()
  const page = await harness.commit(
    (tx) =>
      tx.scanEntries(
        { conversationId: ROOT_CONVERSATION_ID, minEntryId: first, order: 'ascending' },
        limit,
      ),
    context,
  )
  return {
    entries: page.items
      .filter((entry) => request.throughEntry === undefined || entry.id <= request.throughEntry)
      .flatMap((entry) => entryText(entry) ?? []),
    through: Math.min(page.items.at(-1)?.id ?? request.after, request.throughEntry ?? Infinity),
    end:
      page.next === undefined ||
      (request.throughEntry !== undefined &&
        (page.items.at(-1)?.id ?? request.after) >= request.throughEntry),
  }
}

function appended(entry: EntryRecord): AgentEvent {
  return { type: 'entry_appended', entry }
}

export async function earlierEntries(
  harness: Harness,
  request: { before: number; limit: number },
): Promise<HistoryPage> {
  const last = request.before - 1
  if (!isEntryId(last)) throw new TypeError('before must be an entry ID')
  const conversation = await harness.root(context)
  const page = await conversation.entries({ maxEntryId: last }, request.limit, undefined, context)
  const reset = page.items.findIndex((entry) => entry.kind === ResetEntry.kind)
  const items = reset === -1 ? page.items : page.items.slice(0, reset)
  const oldest = items.at(-1)
  return {
    events: items.toReversed().map((entry) => JSON.stringify(appended(entry))),
    ...(reset === -1 && page.next && oldest ? { nextBefore: oldest.id } : {}),
  }
}

async function readArchived(
  sources: EntrySources,
  after: number,
  limit: number,
  pruned: number,
): Promise<EntryPage> {
  const segment = await nextArchivedSegment(sources.db, sources.agentId, after)
  if (segment === undefined || segment.firstEntry > pruned) {
    return { entries: [], through: pruned, end: false }
  }
  const page = await readArchivedText(sources.archive, segment.r2Prefix, after, limit)
  return { entries: page.entries, through: page.through ?? segment.lastEntry, end: false }
}

export async function entryTime(sources: EntrySources, id: number): Promise<number | undefined> {
  if (!isEntryId(id)) return undefined
  if (id <= prunedThrough(await sources.local())) {
    return entryRecordTime(
      await archivedEntryById(sources.db, sources.archive, sources.agentId, id),
    )
  }
  const harness = await sources.harness()
  const page = await harness.commit(
    (tx) =>
      tx.scanEntries(
        { conversationId: ROOT_CONVERSATION_ID, minEntryId: id, order: 'ascending' },
        1,
      ),
    context,
  )
  const entry = page.items[0]
  return entry?.id === id ? entryRecordTime(entry) : undefined
}

export async function latestEntryId(harness: Harness): Promise<number | undefined> {
  return harness.commit(async (tx) => {
    const page = await tx.scanEntries(
      { conversationId: ROOT_CONVERSATION_ID, order: 'descending' },
      1,
    )
    return page.items[0]?.id
  }, context)
}
