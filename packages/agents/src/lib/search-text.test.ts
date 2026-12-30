import { gen, propTest, property } from '../testing/property.ts'
import { expect, it } from 'vite-plus/test'
import {
  indexedTermRanges,
  searchTermSets,
  storedTerms,
  matchableTerms,
  matchableText,
} from './search-text.ts'

const token = gen.constantFrom(
  'サーバー',
  'サーバ',
  'メモリ',
  '検索',
  'データ',
  'a',
  'A',
  'Ａ',
  'e\u0301',
  '\u00e9',
  'か\u3099',
  'カ\u3099',
  'は\u3099',
  'a\u0301\u0327',
  'ＡＢ',
  'ｻｰﾊﾞｰ',
  'ー',
  ' ',
  '、',
  'ﬀ',
  '①',
)
const text = gen.array(token, { minLength: 0, maxLength: 6 }).map((parts) => parts.join(''))

function folded(slice: string): string {
  return slice
    .normalize('NFKC')
    .toLowerCase()
    .replace(/([ァ-ヴ])ー+/g, '$1')
}

propTest(
  'indexedTermRanges ranges match their terms',
  property(text, (source) => {
    const terms = storedTerms(source)
    for (const prefix of [false, true]) {
      let lastEnd = -1
      for (const range of indexedTermRanges(source, { terms, prefix })) {
        expect(range.start >= 0 && range.start <= range.end && range.end <= source.length).toBe(
          true,
        )
        const slice = folded(source.slice(range.start, range.end))
        if (prefix) expect(slice.startsWith(range.term), `prefix ${range.term}`).toBe(true)
        else expect(slice, `exact ${range.term}`).toBe(range.term)
        expect(range.end >= lastEnd, 'ranges in ending order').toBe(true)
        lastEnd = range.end
      }
    }
  }),
)

propTest(
  'every stored term is found in its own text',
  property(text, (source) => {
    for (const term of storedTerms(source)) {
      const ranges = [...indexedTermRanges(source, { terms: [term], prefix: false })]
      expect(
        ranges.some((range) => range.term === term),
        `term found: ${term}`,
      ).toBe(true)
    }
  }),
)

it('folds a long-vowel mark split into its own segment', () => {
  const source = 'サーバーサーバーー'
  expect(storedTerms(source)).toEqual(['サバサバ', 'サバ'])
  const ranges = [...indexedTermRanges(source, { terms: ['サバサバ'], prefix: false })]
  expect(ranges).toEqual([{ term: 'サバサバ', start: 0, end: source.length }])
})

propTest(
  'the first search term set finds its terms in the query',
  property(text, (query) => {
    const [first] = searchTermSets(query)
    if (first === undefined) return
    for (const term of first.terms) {
      const ranges = [...indexedTermRanges(query, { terms: [term], prefix: false })]
      expect(
        ranges.some((range) => range.term === term),
        `term found: ${term}`,
      ).toBe(true)
    }
  }),
)

it('matches the words of a question without its particles or long vowels', () => {
  expect(matchableTerms('A社の担当は誰')).not.toContain('の')
  const text = matchableText('コンピューターの担当はＡ社の佐々木さん')
  for (const term of matchableTerms('コンピュータ A社')) expect(text).toContain(term)
  expect(matchableTerms('それ')).toEqual(['それ'])
})
