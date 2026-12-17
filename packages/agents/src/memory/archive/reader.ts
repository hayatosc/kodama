import * as v from 'valibot'
import { isRecord } from '../../lib/record.ts'
import { entryText } from '../transcript.ts'
import type { EntryText } from '../transcript.ts'
import { nextArchivedSegment } from '../store/archive.repository.ts'
import type { MemoryDb } from '../store/db.ts'
import { isEntryRecord } from './segment.ts'
import type { Chunk } from './segment.ts'
import type { EntryRecord } from '@earendil-works/pi-durable'

interface ArchivedEntry {
  id: number
  entry: EntryRecord | undefined
}

const lineSchema = v.object({ id: v.number(), record: v.unknown() })

function parseLines(text: string): ArchivedEntry[] {
  return text
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => {
      const { id, record } = v.parse(lineSchema, JSON.parse(line))
      return { id, entry: isEntryRecord(record) ? record : undefined }
    })
}

export async function readSegment(
  bucket: R2Bucket,
  prefix: string,
  range?: { start: number; end: number },
): Promise<ArchivedEntry[]> {
  const object = await bucket.get(
    `${prefix}.jsonl`,
    range === undefined
      ? undefined
      : { range: { offset: range.start, length: range.end - range.start } },
  )
  if (object === null) throw new Error(`Archived entries ${prefix} are missing`)
  return parseLines(await object.text())
}

export async function archivedEntryById(
  db: MemoryDb,
  bucket: R2Bucket,
  agentId: string,
  id: number,
): Promise<EntryRecord | undefined> {
  const segment = await nextArchivedSegment(db, agentId, id - 1)
  if (!segment || segment.firstEntry > id) return undefined
  const object = await bucket.get(`${segment.r2Prefix}.jsonl`)
  if (!object) return undefined
  let pending = ''
  for await (const chunk of object.body.pipeThrough(new TextDecoderStream())) {
    pending += chunk
    const end = pending.lastIndexOf('\n')
    if (end < 0) continue
    for (const row of parseLines(pending.slice(0, end))) {
      if (row.id >= id) return row.id === id ? row.entry : undefined
    }
    pending = pending.slice(end + 1)
  }
  return parseLines(pending).find((row) => row.id === id)?.entry
}

const wordIndexSchema = v.pipe(
  v.custom<Record<string, unknown>>(isRecord),
  v.transform((words) => Object.entries(words)),
  v.array(v.tuple([v.string(), v.array(v.number())])),
  v.transform((entries) => Object.fromEntries(entries)),
)

export const indexSchema = v.object({
  format: v.number(),
  searchVersion: v.number(),
  chunks: v.array(
    v.object({
      first: v.number(),
      last: v.number(),
      start: v.number(),
      end: v.number(),
      at: v.number(),
    }),
  ),
  words: wordIndexSchema,
})

export async function readJson<T>(
  bucket: R2Bucket,
  key: string,
  schema: v.GenericSchema<unknown, T>,
): Promise<{ value: T; bytes: number } | undefined> {
  const object = await bucket.get(key)
  if (object === null) return undefined
  const text = await object.text()
  const parsed: unknown = JSON.parse(text)
  return { value: v.parse(schema, parsed), bytes: object.size }
}

export async function readArchivedText(
  bucket: R2Bucket,
  prefix: string,
  after: number,
  limit: number,
): Promise<{ entries: EntryText[]; through: number | undefined }> {
  const index = await readJson(bucket, `${prefix}.index.json`, indexSchema)
  if (index === undefined) throw new Error(`Archive index ${prefix} is missing`)
  const chunks: Chunk[] = []
  let covered = 0
  for (const chunk of index.value.chunks) {
    if (chunk.last <= after) continue
    chunks.push(chunk)
    covered += chunk.last - Math.max(chunk.first, after + 1) + 1
    if (covered >= limit) break
  }
  const first = chunks[0]
  const last = chunks.at(-1)
  if (first === undefined || last === undefined) return { entries: [], through: undefined }
  const page = (await readSegment(bucket, prefix, { start: first.start, end: last.end }))
    .filter((entry) => entry.id > after)
    .slice(0, limit)
  const entries = page.flatMap(({ entry }) => (entry === undefined ? [] : (entryText(entry) ?? [])))
  return { entries, through: page.at(-1)?.id ?? last.last }
}
