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
import { searchWords } from '../../lib/search-text.ts'
import { entryText } from '../transcript.ts'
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
type Cursor = v.InferOutput<typeof cursorSchema>

type ChunkPosition = NonNullable<Cursor['nextChunk']>

function newestChunkFirst(a: ChunkPosition, b: ChunkPosition): number {
  return b.at - a.at || b.first - a.first
}

function readCursor(value: string): Cursor {
  try {
    const parsed: unknown = JSON.parse(atob(value.replaceAll('-', '+').replaceAll('_', '/')))
    return v.parse(cursorSchema, parsed)
  } catch {
    throw new TypeError('Invalid history search cursor')
  }
}

function encodeCursor(cursor: Cursor): string {
  return btoa(JSON.stringify(cursor)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

/** Chunks containing every word: merged words, then original segments, then prefixes. */
function matchChunks(index: SegmentIndex, query: string, before: number | undefined): number[] {
  const { merged, segments } = searchWords(query)
  const containing = (list: readonly string[], lookup: (word: string) => number[]) => {
    if (list.length === 0) return []
    const sets = list.map((word) => new Set(lookup(word)))
    const [firstSet, ...rest] = sets
    return [...(firstSet ?? [])].filter((chunk) => {
      const range = index.chunks[chunk]
      return (
        range !== undefined &&
        (before === undefined || range.at < before) &&
        rest.every((set) => set.has(chunk))
      )
    })
  }
  const exact = (word: string) =>
    Object.hasOwn(index.words, word) ? (index.words[word] ?? []) : []
  const prefix = (word: string) =>
    Object.entries(index.words).flatMap(([key, chunks]) => (key.startsWith(word) ? chunks : []))
  for (const attempt of [containing(merged, exact), containing(segments, exact)]) {
    if (attempt.length > 0) return attempt
  }
  return containing(merged, prefix)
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
  const cursor = options.cursor === undefined ? undefined : readCursor(options.cursor)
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
    nextCursor: encodeCursor({
      lastAt: segment.lastAt,
      lastEntry: segment.lastEntry,
      nextEntry,
      nextChunk,
      before,
    }),
  })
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
    const chunks = matchChunks(index.value, query, before)
      .map((chunkIndex) => index.value.chunks[chunkIndex])
      .filter((chunk) => chunk !== undefined)
      .filter((chunk) => nextEntry === undefined || chunk.first <= nextEntry)
      .filter((chunk) => nextChunk === undefined || newestChunkFirst(chunk, nextChunk) >= 0)
      .sort(newestChunkFirst)
    for (const chunk of chunks) {
      if (result.hits.length >= limit)
        return pause(segment, nextEntry, { at: chunk.at, first: chunk.first })
      const entries = await readSegment(bucket, segment.r2Prefix, chunk)
      const text = entries
        .flatMap(({ entry }) => {
          const line = entry === undefined ? undefined : entryText(entry)
          return line === undefined ? [] : [`#${line.id} ${line.role}: ${line.text}`]
        })
        .join('\n')
        .slice(0, HIT_TEXT_LIMIT)
      result.hits.push({ firstEntry: chunk.first, lastEntry: chunk.last, at: chunk.at, text })
      visited(chunk.at)
    }
    if (index.value.chunks.length === 0) visited(segment.firstAt)
    for (const chunk of index.value.chunks) visited(chunk.at)
  }
  return result
}
