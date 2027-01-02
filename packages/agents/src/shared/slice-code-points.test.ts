import { describe, expect, it } from 'vite-plus/test'
import { sliceCodePoints } from './slice-code-points.ts'
import { gen, propTest, property } from '../testing/property.ts'

function walk(text: string, start: number, end: number): string {
  let out = ''
  let offset = 0
  for (const char of text) {
    const next = offset + char.length
    if (offset >= start && next <= end) out += char
    offset = next
  }
  return out
}

const samples = [
  '',
  'a',
  'abc',
  'é',
  '語',
  '😀',
  'a😀b',
  '😀😀',
  'a\u0301',
  '👩‍💻',
  'a'.repeat(32) + '😀' + '語'.repeat(8),
]

describe('sliceCodePoints', () => {
  it('matches a code-point walk at every UTF-16 boundary', () => {
    for (const text of samples) {
      const limit = text.length + 2
      for (let start = 0; start <= limit; start++) {
        for (let end = 0; end <= limit; end++) {
          expect(sliceCodePoints(text, start, end)).toBe(walk(text, start, end))
        }
      }
    }
  })
})

const input = gen
  .tuple(
    gen.array(gen.constantFrom('a', '😀', '𝄞', 'é', 'e\u0301', 'あ', ' '), {
      minLength: 0,
      maxLength: 6,
    }),
    gen.int({ min: 0, max: 12 }),
    gen.int({ min: 0, max: 12 }),
  )
  .map(([parts, first, second]) => {
    const text = parts.join('')
    const low = Math.min(first, second, text.length)
    const high = Math.min(Math.max(first, second), text.length)
    return { text, start: low, end: high }
  })

function wholeCodePoints(text: string, start: number, end: number): string {
  let out = ''
  let offset = 0
  for (const char of text) {
    if (offset >= start && offset + char.length <= end) out += char
    offset += char.length
  }
  return out
}

propTest(
  'sliceCodePoints keeps only whole code points inside the range',
  property(input, ({ text, start, end }) => {
    const result = sliceCodePoints(text, start, end)
    expect(result, 'whole code points in range').toBe(wholeCodePoints(text, start, end))
    expect(result.length <= end - start, 'result fits the range').toBe(true)
  }),
)
