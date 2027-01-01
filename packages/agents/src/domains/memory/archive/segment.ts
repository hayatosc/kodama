import type { EntryRecord } from '@earendil-works/pi-durable'
import { isRecord } from '../../../shared/record.ts'
import { SEARCH_VERSION, storedSearchText } from '../../../shared/search-text.ts'
import { entryText } from '../transcript.ts'
import { sha256Hex } from '../../../shared/hash.ts'

const ARCHIVE_FORMAT = 1
const PI_DURABLE_VERSION = '1.2.0'
const CHUNK_CHARS = 2_000

interface EntryRow {
  id: number
  record: string
}

export interface Chunk {
  first: number
  last: number
  start: number
  end: number
  at: number
}

export interface SegmentIndex {
  format: number
  searchVersion: number
  chunks: Chunk[]
  words: Record<string, number[]>
}

interface SegmentManifest {
  format: number
  agentId: string
  firstEntry: number
  lastEntry: number
  entryCount: number
  firstAt: number
  lastAt: number
  sha256: string
  bytes: number
  piDurable: string
}

interface SegmentFiles {
  jsonl: string
  manifest: SegmentManifest
  index: SegmentIndex
}

export function segmentId(agentId: string, first: number, last: number): string {
  return `${agentId}/${first}-${last}`
}

export function segmentPrefix(agentId: string, first: number, last: number): string {
  return `archive/${segmentId(agentId, first, last)}`
}

export function isEntryRecord(value: unknown): value is EntryRecord {
  return isRecord(value) && typeof value['kind'] === 'string'
}

function parseEntry(json: string): EntryRecord | undefined {
  const value: unknown = JSON.parse(json)
  return isEntryRecord(value) ? value : undefined
}

export function entryRecordTime(entry: EntryRecord | undefined): number | undefined {
  for (const message of entry?.model ?? []) {
    const value: unknown = message
    if (isRecord(value) && typeof value['timestamp'] === 'number') return value['timestamp']
  }
  return undefined
}

export async function buildSegment(
  agentId: string,
  rows: readonly EntryRow[],
  now: number,
): Promise<SegmentFiles> {
  const first = rows[0]
  const last = rows.at(-1)
  if (first === undefined || last === undefined) throw new Error('A segment needs entries')
  const encoder = new TextEncoder()
  const lines: string[] = []
  const chunks: Chunk[] = []
  const words = new Map<string, number[]>()
  let offset = 0
  let previousAt = now
  let firstAt = Infinity
  let lastAt = -Infinity
  let pending:
    | { first: number; last: number; start: number; end: number; at: number; text: string[] }
    | undefined

  const flush = () => {
    if (pending === undefined) return
    const index = chunks.length
    firstAt = Math.min(firstAt, pending.at)
    lastAt = Math.max(lastAt, pending.at)
    chunks.push({
      first: pending.first,
      last: pending.last,
      start: pending.start,
      end: pending.end,
      at: pending.at,
    })
    for (const word of new Set(storedSearchText(pending.text.join('\n')).split(' '))) {
      if (word.length === 0) continue
      const matches = words.get(word)
      if (matches === undefined) words.set(word, [index])
      else matches.push(index)
    }
    pending = undefined
  }

  for (const row of rows) {
    const line = `{"id":${row.id},"record":${row.record}}\n`
    const start = offset
    offset += encoder.encode(line).byteLength
    lines.push(line)
    const entry = parseEntry(row.record)
    const at = entryRecordTime(entry) ?? previousAt
    previousAt = at
    const text = entry === undefined ? undefined : entryText(entry)
    if (text === undefined) continue
    pending ??= { first: row.id, last: row.id, start, end: offset, at, text: [] }
    pending.last = row.id
    pending.end = offset
    pending.text.push(`${text.role}: ${text.text}`)
    if (pending.text.join('\n').length >= CHUNK_CHARS) flush()
  }
  flush()

  const jsonl = lines.join('')
  const bytes = encoder.encode(jsonl)
  const manifest: SegmentManifest = {
    format: ARCHIVE_FORMAT,
    agentId,
    firstEntry: first.id,
    lastEntry: last.id,
    entryCount: rows.length,
    firstAt: chunks.length ? firstAt : previousAt,
    lastAt: chunks.length ? lastAt : previousAt,
    sha256: await sha256Hex(bytes),
    bytes: bytes.byteLength,
    piDurable: PI_DURABLE_VERSION,
  }
  return {
    jsonl,
    manifest,
    index: {
      format: ARCHIVE_FORMAT,
      searchVersion: SEARCH_VERSION,
      chunks,
      words: Object.fromEntries(words),
    },
  }
}

export async function exportSegment(
  bucket: R2Bucket,
  prefix: string,
  files: SegmentFiles,
): Promise<void> {
  await bucket.put(`${prefix}.jsonl`, files.jsonl, { sha256: files.manifest.sha256 })
  await bucket.put(`${prefix}.index.json`, JSON.stringify(files.index))
  await bucket.put(`${prefix}.manifest.json`, JSON.stringify(files.manifest))
  const stored = await bucket.head(`${prefix}.jsonl`)
  const index = await bucket.head(`${prefix}.index.json`)
  const manifest = await bucket.head(`${prefix}.manifest.json`)
  if (stored?.size !== files.manifest.bytes || index === null || manifest === null) {
    throw new Error(`Archive export of ${prefix} could not be verified`)
  }
}
