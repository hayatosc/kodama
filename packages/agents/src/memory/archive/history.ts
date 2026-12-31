import * as v from 'valibot'
import type { MemoryDb } from '../store/db.ts'
import { historySegments } from '../store/archive.repository.ts'
import { indexedTermRanges, partialTermSet, searchTermSets } from '../../lib/search-text.ts'
import type { TermSet } from '../../lib/search-text.ts'
import { sliceCodePoints } from '../../lib/slice-code-points.ts'
import { entryText } from '../transcript.ts'
import type { EntryText } from '../transcript.ts'
import { indexSchema, readJson, readSegment } from './reader.ts'
import type { SegmentIndex } from './segment.ts'

const HISTORY_READ_BUDGET_BYTES = 4 * 1024 * 1024
const HIT_TEXT_LIMIT = 4_000
const SEGMENTS_PER_SEARCH = 100

const positionNumber = v.pipe(v.number(), v.safeInteger(), v.minValue(0))
const cursorSchema = v.object({
  lastAt: positionNumber,
  lastEntry: positionNumber,
  nextEntry: v.optional(positionNumber),
  nextChunk: v.optional(v.object({ at: v.number(), first: positionNumber })),
  before: v.optional(positionNumber),
  partial: v.optional(v.boolean()),
})
export type HistoryCursor = v.InferOutput<typeof cursorSchema>
type Cursor = HistoryCursor

type ChunkPosition = NonNullable<Cursor['nextChunk']>

function newestChunkFirst(a: ChunkPosition, b: ChunkPosition): number {
  return b.at - a.at || b.first - a.first
}

export function decodeHistoryCursor(value: string): HistoryCursor {
  try {
    const parsed: unknown = JSON.parse(atob(value.replaceAll('-', '+').replaceAll('_', '/')))
    return v.parse(cursorSchema, parsed)
  } catch {
    throw new TypeError('Invalid history search cursor')
  }
}

export function encodeHistoryCursor(cursor: HistoryCursor): string {
  return btoa(JSON.stringify(cursor)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

function matchChunks(index: SegmentIndex, termSets: TermSet[], before: number | undefined) {
  const containing = ({ terms, atLeast = terms.length }: TermSet, lookup: typeof exact) => {
    const matched = new Map<number, number>()
    for (const word of terms)
      for (const chunk of new Set(lookup(word))) matched.set(chunk, (matched.get(chunk) ?? 0) + 1)
    return [...matched].flatMap(([chunk, count]) => {
      const range = index.chunks[chunk]
      return range !== undefined && (before === undefined || range.at < before) && count >= atLeast
        ? [range]
        : []
    })
  }
  const exact = (word: string) =>
    Object.hasOwn(index.words, word) ? (index.words[word] ?? []) : []
  const prefix = (word: string) =>
    Object.entries(index.words).flatMap(([key, chunks]) => (key.startsWith(word) ? chunks : []))
  for (const set of termSets) {
    const matches = containing(set, set.prefix ? prefix : exact)
    if (matches.length) return matches.map((chunk) => ({ chunk, set }))
  }
  return []
}

export function hitExcerpt(lines: EntryText[], set: TermSet): string {
  const display = lines.map((line) => `#${line.id} ${line.role}: ${line.text}`).join('\n')
  if (display.length <= HIT_TEXT_LIMIT) return display
  const text = lines.map((line) => `${line.role}: ${line.text}`).join('\n')
  let bestStart = 0
  let bestCount = 0
  const latest = new Map<string, number>()
  for (const { term, start, end } of indexedTermRanges(text, set)) {
    latest.set(term, Math.max(start, latest.get(term) ?? 0))
    const fitting = [...latest.values()].filter((at) => at >= end - HIT_TEXT_LIMIT)
    if (fitting.length > bestCount) {
      const first = Math.min(...fitting)
      bestStart = Math.max(0, Math.floor((first + end - HIT_TEXT_LIMIT) / 2))
      bestCount = fitting.length
      if (bestCount === set.terms.length) break
    } else if (!bestCount) bestStart = start
  }
  return sliceCodePoints(text, bestStart, bestStart + HIT_TEXT_LIMIT)
}

export interface HistoryHit {
  firstEntry: number
  lastEntry: number
  at: number
  text: string
}

export interface HistoryResult {
  hits: HistoryHit[]
  searchedBefore: number | undefined
  nextCursor: string | undefined
  complete: boolean
}

interface HistorySearchOptions {
  before?: number
  cursor?: string
  limit?: number
  budgetBytes?: number
}

export async function searchHistory(
  db: MemoryDb,
  bucket: R2Bucket,
  agentId: string,
  query: string,
  options: HistorySearchOptions = {},
): Promise<HistoryResult> {
  const cursor = options.cursor === undefined ? undefined : decodeHistoryCursor(options.cursor)
  if (cursor?.partial) return searchSegments(db, bucket, agentId, query, options, true)
  const result = await searchSegments(db, bucket, agentId, query, options, false)
  if (cursor !== undefined || result.hits.length > 0 || !result.complete) return result
  return searchSegments(db, bucket, agentId, query, options, true)
}

async function searchSegments(
  db: MemoryDb,
  bucket: R2Bucket,
  agentId: string,
  query: string,
  options: HistorySearchOptions,
  partial: boolean,
): Promise<HistoryResult> {
  const limit = options.limit ?? 5
  const budget = options.budgetBytes ?? HISTORY_READ_BUDGET_BYTES
  const cursor = options.cursor === undefined ? undefined : decodeHistoryCursor(options.cursor)
  if (cursor !== undefined && options.before !== undefined && options.before !== cursor.before) {
    throw new TypeError('A history search cursor keeps its original before bound')
  }
  const before = cursor === undefined ? options.before : cursor.before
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
      ...(partial && { partial }),
    }),
  })
  const sets = partial ? [partialTermSet(query)] : searchTermSets(query)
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
