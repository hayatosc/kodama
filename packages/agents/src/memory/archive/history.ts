/**
 * `history_search` over an agent's archived segments.
 *
 * @see docs/memory.md — Archive index
 *
 * @module
 */
import * as v from 'valibot'
import type { MemoryDb } from '../store/db.ts'
import { historySegments } from '../store/archive.repository.ts'
import { indexedTermRanges, searchTermSets } from '../../lib/search-text.ts'
import type { TermSet } from '../../lib/search-text.ts'
import { sliceCodePoints } from '../../lib/slice-code-points.ts'
import { entryText } from '../transcript.ts'
import type { EntryText } from '../transcript.ts'
import { indexSchema, readJson, readSegment } from './reader.ts'
import type { SegmentIndex } from './segment.ts'

/** Bytes of index objects one search reads, at most. */
export const HISTORY_READ_BUDGET_BYTES = 4 * 1024 * 1024
const HIT_TEXT_LIMIT = 4_000
const SEGMENTS_PER_SEARCH = 100

const positionNumber = v.pipe(v.number(), v.safeInteger(), v.minValue(0))
const cursorSchema = v.object({
  lastAt: positionNumber,
  lastEntry: positionNumber,
  // Older cursors skipped chunks by entry ID. Keep that upper bound until the segment is done.
  nextEntry: v.optional(positionNumber),
  nextChunk: v.optional(v.object({ at: v.number(), first: positionNumber })),
  before: v.optional(positionNumber),
})
/** A history search position. Optional fields keep an older chunk bound. */
export type HistoryCursor = v.InferOutput<typeof cursorSchema>
type Cursor = HistoryCursor

type ChunkPosition = NonNullable<Cursor['nextChunk']>

function newestChunkFirst(a: ChunkPosition, b: ChunkPosition): number {
  return b.at - a.at || b.first - a.first
}

/** Decode a history search cursor. Anything outside the schema is rejected. */
export function decodeHistoryCursor(value: string): HistoryCursor {
  try {
    const parsed: unknown = JSON.parse(atob(value.replaceAll('-', '+').replaceAll('_', '/')))
    return v.parse(cursorSchema, parsed)
  } catch {
    throw new TypeError('Invalid history search cursor')
  }
}

/** Encode a history search position as a URL-safe cursor. */
export function encodeHistoryCursor(cursor: HistoryCursor): string {
  return btoa(JSON.stringify(cursor)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

/** Chunks containing every word: merged words, then original segments, then prefixes. */
function matchChunks(index: SegmentIndex, termSets: TermSet[], before: number | undefined) {
  const containing = (list: readonly string[], lookup: (word: string) => number[]) => {
    if (list.length === 0) return []
    const sets = list.map((word) => new Set(lookup(word)))
    const [firstSet, ...rest] = sets
    return [...(firstSet ?? [])].flatMap((chunk) => {
      const range = index.chunks[chunk]
      return range !== undefined &&
        (before === undefined || range.at < before) &&
        rest.every((set) => set.has(chunk))
        ? [range]
        : []
    })
  }
  const exact = (word: string) =>
    Object.hasOwn(index.words, word) ? (index.words[word] ?? []) : []
  const prefix = (word: string) =>
    Object.entries(index.words).flatMap(([key, chunks]) => (key.startsWith(word) ? chunks : []))
  for (const set of termSets) {
    const matches = containing(set.terms, set.prefix ? prefix : exact)
    if (matches.length) return matches.map((chunk) => ({ chunk, set }))
  }
  return []
}

/** Choose an original-text window with as many of the indexed query words as fit. */
function hitExcerpt(lines: EntryText[], set: TermSet): string {
  const display = lines.map((line) => `#${line.id} ${line.role}: ${line.text}`).join('\n')
  if (display.length <= HIT_TEXT_LIMIT) return display
  // IDs label the result, but aren't indexed words. Search only the text the indexer saw.
  const text = lines.map((line) => `${line.role}: ${line.text}`).join('\n')
  let bestStart = 0
  let bestCount = 0
  const latest = new Map<string, number>()
  for (const { term, start, end } of indexedTermRanges(text, set)) {
    latest.set(term, Math.max(start, latest.get(term) ?? 0))
    // For a window ending at this match only the latest start of each term matters.
    const fitting = [...latest.values()].filter((at) => at >= end - HIT_TEXT_LIMIT)
    if (fitting.length > bestCount) {
      const first = Math.min(...fitting)
      bestStart = Math.max(0, Math.floor((first + end - HIT_TEXT_LIMIT) / 2))
      bestCount = fitting.length
      if (bestCount === set.terms.length) break
    } else if (!bestCount) bestStart = start // A single oversized word: show its beginning.
  }
  return sliceCodePoints(text, bestStart, bestStart + HIT_TEXT_LIMIT)
}

/** A matching chunk of archived text. */
export interface HistoryHit {
  firstEntry: number
  lastEntry: number
  at: number
  text: string
}

/** What one search found, and how far back it looked. */
export interface HistoryResult {
  hits: HistoryHit[]
  /** The oldest time visited, for display; equal timestamps require `nextCursor` to resume. */
  searchedBefore: number | undefined
  /** Opaque continuation for the same query; includes the original time bound. */
  nextCursor: string | undefined
  /** Every eligible archived range of the agent was searched. */
  complete: boolean
}

/**
 * Search an agent's archived entries, newest first, within the read budget.
 *
 * @returns The matches and a continuation cursor when eligible history remains.
 * @throws {@link TypeError} When the cursor is invalid or its time bound is changed.
 */
export async function searchHistory(
  db: MemoryDb,
  bucket: R2Bucket,
  agentId: string,
  query: string,
  options: { before?: number; cursor?: string; limit?: number; budgetBytes?: number } = {},
): Promise<HistoryResult> {
  const limit = options.limit ?? 5
  const budget = options.budgetBytes ?? HISTORY_READ_BUDGET_BYTES
  const cursor = options.cursor === undefined ? undefined : decodeHistoryCursor(options.cursor)
  if (cursor !== undefined && options.before !== undefined && options.before !== cursor.before) {
    throw new TypeError('A history search cursor keeps its original before bound')
  }
  const before = cursor === undefined ? options.before : cursor.before
  // Legacy catalog bounds can exclude their own chunks. Apply the time bound to the index instead.
  const segments = await historySegments(db, agentId, SEGMENTS_PER_SEARCH + 1, cursor)
  const result: HistoryResult = {
    hits: [],
    searchedBefore: undefined,
    nextCursor: undefined,
    complete: true,
  }
  const visited = (at: number) => {
    result.searchedBefore = Math.min(result.searchedBefore ?? at, at)
  }
  const pause = (
    segment: (typeof segments)[number],
    nextEntry?: number,
    nextChunk?: ChunkPosition,
  ): HistoryResult => ({
    ...result,
    complete: false,
    nextCursor: encodeHistoryCursor({
      lastAt: segment.lastAt,
      lastEntry: segment.lastEntry,
      nextEntry,
      nextChunk,
      before,
    }),
  })
  const sets = searchTermSets(query)
  let read = 0
  for (const [position, segment] of segments.entries()) {
    const resume =
      cursor?.lastEntry === segment.lastEntry && cursor.lastAt === segment.lastAt
        ? cursor
        : undefined
    const nextEntry = resume?.nextEntry
    const nextChunk = resume?.nextChunk
    if (position === SEGMENTS_PER_SEARCH || read >= budget || result.hits.length >= limit) {
      return pause(segment, nextEntry, nextChunk)
    }
    const index = await readJson(bucket, `${segment.r2Prefix}.index.json`, indexSchema)
    if (index === undefined) {
      visited(segment.firstAt)
      continue
    }
    read += index.bytes
    const chunks = matchChunks(index.value, sets, before)
      .filter(({ chunk }) => nextEntry === undefined || chunk.first <= nextEntry)
      .filter(({ chunk }) => nextChunk === undefined || newestChunkFirst(chunk, nextChunk) >= 0)
      .sort((a, b) => newestChunkFirst(a.chunk, b.chunk))
    for (const { chunk, set } of chunks) {
      if (result.hits.length >= limit)
        return pause(segment, nextEntry, { at: chunk.at, first: chunk.first })
      const entries = await readSegment(bucket, segment.r2Prefix, chunk)
      const lines = entries.flatMap(({ entry }) =>
        entry === undefined ? [] : (entryText(entry) ?? []),
      )
      result.hits.push({
        firstEntry: chunk.first,
        lastEntry: chunk.last,
        at: chunk.at,
        text: hitExcerpt(lines, set),
      })
      visited(chunk.at)
    }
    if (index.value.chunks.length === 0) visited(segment.firstAt)
    for (const chunk of index.value.chunks) visited(chunk.at)
  }
  return result
}
