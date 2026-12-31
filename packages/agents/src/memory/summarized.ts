import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { ResetEntry, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { EntryId, EntryRecord, Harness } from '@earendil-works/pi-durable'
import { matchableText, matchableTerms } from '../lib/search-text.ts'
import { hitExcerpt } from './archive/history.ts'
import type { HistoryHit } from './archive/history.ts'
import { entryRecordTime } from './archive/segment.ts'
import { entryText } from './transcript.ts'
import type { EntryText } from './transcript.ts'

const PAGE = 200
const PASSAGE_CHARS = 1_500
const SEARCH_CHARS = 4_000_000
const HITS = 5

interface Passage {
  entries: EntryText[]
  chars: number
  at: number
}

function isEntryId(value: number): value is EntryId {
  return Number.isSafeInteger(value) && value > 0
}

async function* summarizedEntries(harness: Harness): AsyncGenerator<EntryRecord> {
  const marker = await harness.commit(
    (tx) => tx.latestHeadMarker(ROOT_CONVERSATION_ID),
    BACKGROUND_CONTEXT,
  )
  if (marker === undefined || marker.kind === ResetEntry.kind) return
  for (let last = marker.head - 1; isEntryId(last);) {
    const maxEntryId = last
    const page = await harness.commit(
      (tx) =>
        tx.scanEntries(
          { conversationId: ROOT_CONVERSATION_ID, maxEntryId, order: 'descending' },
          PAGE,
        ),
      BACKGROUND_CONTEXT,
    )
    for (const entry of page.items) {
      if (entry.kind === ResetEntry.kind) return
      yield entry
    }
    const oldest = page.items.at(-1)
    if (page.next === undefined || oldest === undefined) return
    last = oldest.id - 1
  }
}

async function passages(harness: Harness, before: number | undefined): Promise<Passage[]> {
  const found: Passage[] = []
  let current: Passage | undefined
  let read = 0
  let at = Infinity
  for await (const entry of summarizedEntries(harness)) {
    at = entryRecordTime(entry) ?? at
    if (before !== undefined && at >= before) continue
    const text = entryText(entry)
    if (text === undefined || text.role === 'summary') continue
    if (current === undefined) {
      current = { entries: [], chars: 0, at }
      found.push(current)
    }
    current.entries.unshift(text)
    current.chars += text.text.length
    current.at = at
    read += text.text.length
    if (current.chars >= PASSAGE_CHARS && text.role === 'user') current = undefined
    if (read >= SEARCH_CHARS) break
  }
  return found
}

/**
 * Finds what was said in the part of the conversation that the model only knows from a summary and
 * that is still stored with the agent. Passages with more, and rarer, words of the query come first.
 */
export async function searchSummarized(
  harness: Harness,
  query: string,
  before?: number,
): Promise<HistoryHit[]> {
  const all = await passages(harness, before)
  const terms = matchableTerms(query)
  const matches = all.map(({ entries }) => {
    const text = matchableText(entries.map((entry) => entry.text).join('\n'))
    return terms.filter((term) => text.includes(term))
  })
  const weights = new Map(
    terms.map((term) => {
      const count = matches.filter((found) => found.includes(term)).length
      return [term, count === 0 ? 0 : Math.log(1 + all.length / count)]
    }),
  )
  const scored = all
    .map((passage, index) => ({
      passage,
      score: (matches[index] ?? []).reduce((sum, term) => sum + (weights.get(term) ?? 0), 0),
    }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
  const best = scored[0]?.score ?? 0
  return scored
    .filter(({ score }) => score >= best / 2)
    .slice(0, HITS)
    .map(({ passage: { entries, at } }) => ({
      firstEntry: entries[0]?.id ?? 0,
      lastEntry: entries.at(-1)?.id ?? 0,
      at,
      text: hitExcerpt(entries, { terms, prefix: true }),
    }))
}
