/**
 * Japanese-aware search words for the `memory_terms` index and the archive index. The Worker
 * segments text with `Intl.Segmenter`.
 *
 * @see docs/memory.md — Search text
 *
 * @module
 */

/** Stored with every indexed row; rows of an older version are segmented again. */
export const SEARCH_VERSION = 1

const segmenter = new Intl.Segmenter('ja', { granularity: 'word' })
const KATAKANA_WORD = /^[\p{Script=Katakana}ー]+$/u
/** サーバー and サーバ are the same word: drop a long-vowel mark after katakana. */
const LONG_VOWEL_AFTER_KATAKANA = /([ァ-ヴ])ー+/g

/**
 * The words of a text: `segments` as the segmenter split them, and `merged` with adjacent katakana
 * segments joined into one word.
 */
export type Words = { segments: string[]; merged: string[] }

function normalizedText(text: string): string {
  return text.normalize('NFKC').toLowerCase()
}

function* wordSegments(normalized: string) {
  let previousWasKatakana = false
  for (const { segment, index, isWordLike } of segmenter.segment(normalized)) {
    if (!isWordLike) {
      previousWasKatakana = false
      continue
    }
    const word = segment.replace(LONG_VOWEL_AFTER_KATAKANA, '$1')
    const katakana = KATAKANA_WORD.test(word)
    yield {
      word,
      start: index,
      end: index + segment.length,
      joinsPrevious: katakana && previousWasKatakana,
    }
    previousWasKatakana = katakana
  }
}

/** Word-like segments, normalized; and the same with adjacent katakana segments merged. */
function words(text: string): Words {
  const segments: string[] = []
  const merged: string[] = []
  for (const { word, joinsPrevious } of wordSegments(normalizedText(text))) {
    segments.push(word)
    if (joinsPrevious) merged[merged.length - 1] += word
    else merged.push(word)
  }
  return { segments, merged }
}

/** Map successive normalized boundaries back to the original text, even inside an expanded ligature. */
function sourceOffset(text: string, normalized: string) {
  if (text === normalized) return (index: number) => index
  const characters = text[Symbol.iterator]()
  let previous = 0
  let remaining = 0
  let start = 0
  let end = 0
  return (index: number, edge: 'start' | 'end') => {
    // Count decomposed units on both sides: e.g. ﬁ is two, and either spelling of é is two.
    remaining -= normalized.slice(previous, index).normalize('NFD').length
    previous = index
    while (remaining < 0) {
      const next = characters.next()
      if (next.done) break
      start = end
      end += next.value.length
      remaining += next.value.normalize('NFKD').length
    }
    return edge === 'start' && remaining > 0 ? start : end
  }
}

/** Undo the long-vowel folding up to (but not beyond) a matching prefix. */
function segmentPrefixLength(segment: string, length: number): number {
  for (const match of segment.matchAll(LONG_VOWEL_AFTER_KATAKANA)) {
    if (match.index + 1 >= length) break
    length += match[0].length - 1
  }
  return length
}

/** Original ranges of matching terms, in ending-offset order for bounded archive windows. */
export function* indexedTermRanges(text: string, { terms, prefix }: TermSet) {
  const normalized = normalizedText(text)
  const offset = sourceOffset(text, normalized)
  const parts = wordSegments(normalized)
  let next = parts.next()
  let merged = ''
  let mergedStart = 0
  while (!next.done) {
    const part = next.value
    next = parts.next()
    const start = offset(part.start, 'start')
    if (!part.joinsPrevious) {
      merged = ''
      mergedStart = start
    }
    const before = merged.length
    merged += part.word
    const matches: { term: string; start: number; length: number }[] = []
    for (const term of terms) {
      if (prefix ? part.word.startsWith(term) : part.word === term)
        matches.push({ term, start, length: term.length })
      // A merged prefix is complete in the first segment that reaches its end. An exact
      // merged term is complete only in the final segment of the run.
      if (
        before > 0 &&
        (prefix
          ? term.length > before && merged.startsWith(term)
          : merged === term && !next.value?.joinsPrevious)
      )
        matches.push({ term, start: mergedStart, length: term.length - before })
    }
    for (const match of matches.sort((a, b) => a.length - b.length)) {
      const end = prefix
        ? part.start + segmentPrefixLength(normalized.slice(part.start, part.end), match.length)
        : part.end
      yield { term: match.term, start: match.start, end: offset(end, 'end') }
    }
  }
}

/** The words of a query or of stored text: merged words and the original segments. */
export function searchWords(text: string): Words {
  return words(text)
}

/** Text for an indexed column: merged words, then the original segments that differ. */
export function storedSearchText(text: string): string {
  const { segments, merged } = words(text)
  const mergedWords = new Set(merged)
  return [...merged, ...segments.filter((segment) => !mergedWords.has(segment))].join(' ')
}

/** The distinct words a record is indexed under. */
export function storedTerms(text: string): string[] {
  return [...new Set(storedSearchText(text).split(' '))].filter((term) => term.length > 0)
}

/** One word set a search tries; a record matches when it has every term. */
export interface TermSet {
  terms: string[]
  /** Match terms that start with each word. */
  prefix: boolean
}

/**
 * Word sets to try in order until one matches: merged words, the original segments, then merged
 * words as prefixes. A record matches a set when it has every word. Empty without a word.
 */
export function searchTermSets(query: string): TermSet[] {
  const { segments, merged } = words(query)
  if (merged.length === 0) return []
  const sets: TermSet[] = [{ terms: [...new Set(merged)], prefix: false }]
  const segmentTerms = [...new Set(segments)]
  if (segmentTerms.join(' ') !== sets[0]?.terms.join(' '))
    sets.push({ terms: segmentTerms, prefix: false })
  sets.push({ terms: [...new Set(merged)], prefix: true })
  return sets
}
