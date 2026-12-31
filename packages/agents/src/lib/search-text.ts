export const SEARCH_VERSION = 2

const segmenter = new Intl.Segmenter('ja', { granularity: 'word' })
const KATAKANA_WORD = /^[\p{Script=Katakana}ー]+$/u
const LONG_VOWEL_AFTER_KATAKANA = /([ァ-ヴ])ー+/g

type Words = { segments: string[]; merged: string[] }

function normalizedText(text: string) {
  const composed = text.normalize('NFKC')
  return { composed, normalized: composed.toLowerCase() }
}

function* wordSegments(normalized: string) {
  let previousWasKatakana = false
  for (const { segment, index, isWordLike } of segmenter.segment(normalized)) {
    if (!isWordLike) {
      previousWasKatakana = false
      continue
    }
    let word = segment.replace(LONG_VOWEL_AFTER_KATAKANA, '$1')
    if (previousWasKatakana) word = word.replace(/^ー+/, '')
    const katakana = KATAKANA_WORD.test(segment)
    yield {
      word,
      start: index,
      end: index + segment.length,
      joinsPrevious: katakana && previousWasKatakana,
    }
    previousWasKatakana = katakana
  }
}

function words(text: string): Words {
  const segments: string[] = []
  const merged: string[] = []
  for (const { word, joinsPrevious } of wordSegments(normalizedText(text).normalized)) {
    if (word.length > 0) segments.push(word)
    if (joinsPrevious) merged[merged.length - 1] += word
    else merged.push(word)
  }
  return { segments, merged }
}

function* sourceUnits(text: string) {
  let start = 0
  for (const character of text) {
    const end = start + character.length
    for (const unit of character.normalize('NFKD')) yield { unit, start, end }
    start = end
  }
}

function* composedRanges(text: string, composed: string) {
  const source = sourceUnits(text)
  const pending = new Map<string, { starts: number[]; read: number }>()
  let end = 0
  let normalizedEnd = 0
  for (const character of composed) {
    let start = text.length
    for (const unit of character.normalize('NFD')) {
      const queued = pending.get(unit)
      if (queued) {
        start = Math.min(start, queued.starts[queued.read] ?? start)
        if (++queued.read === queued.starts.length) pending.delete(unit)
        continue
      }
      for (let next = source.next(); !next.done; next = source.next()) {
        const part = next.value
        end = part.end
        if (part.unit === unit) {
          start = Math.min(start, part.start)
          break
        }
        const skipped = pending.get(part.unit)
        if (skipped) skipped.starts.push(part.start)
        else pending.set(part.unit, { starts: [part.start], read: 0 })
      }
    }
    normalizedEnd += character.toLowerCase().length
    yield { start, end, normalizedEnd }
  }
}

function sourceOffset(text: string, composed: string, normalized: string) {
  if (text === normalized) return (index: number) => index
  const ranges = composedRanges(text, composed)
  let current = ranges.next()
  return (index: number, edge: 'start' | 'end') => {
    const inside = edge === 'start' ? index : index - 1
    while (!current.done && current.value.normalizedEnd <= inside) current = ranges.next()
    return current.done ? text.length : current.value[edge]
  }
}

function segmentPrefixLength(segment: string, length: number): number {
  for (const match of segment.matchAll(LONG_VOWEL_AFTER_KATAKANA)) {
    if (match.index + 1 >= length) break
    length += match[0].length - 1
  }
  return length
}

export function* indexedTermRanges(text: string, { terms, prefix }: TermSet) {
  const { composed, normalized } = normalizedText(text)
  const offset = sourceOffset(text, composed, normalized)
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

export function storedSearchText(text: string): string {
  const { segments, merged } = words(text)
  const mergedWords = new Set(merged)
  return [...merged, ...segments.filter((segment) => !mergedWords.has(segment))].join(' ')
}

export function storedTerms(text: string): string[] {
  return [...new Set(storedSearchText(text).split(' '))].filter((term) => term.length > 0)
}

const PARTICLE_LENGTH_HIRAGANA = /^\p{Script=Hiragana}{1,2}$/u

export function matchableText(text: string): string {
  return normalizedText(text).normalized.replace(LONG_VOWEL_AFTER_KATAKANA, '$1')
}

export function matchableTerms(query: string): string[] {
  const { segments } = words(query)
  const meaningful = segments.filter((word) => !PARTICLE_LENGTH_HIRAGANA.test(word))
  return [...new Set(meaningful.length === 0 ? segments : meaningful)]
}

export interface TermSet {
  terms: string[]
  prefix: boolean
  /** How many of the terms a text needs. All of them when left out. */
  atLeast?: number
}

/** For a query of many words, no text may hold all of them: the texts with most of them. */
export function partialTermSet(query: string): TermSet {
  const terms = matchableTerms(query)
  return { terms, prefix: false, atLeast: Math.ceil(terms.length / 2) }
}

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
