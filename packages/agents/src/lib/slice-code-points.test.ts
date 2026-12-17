import { describe, expect, it } from 'vite-plus/test'
import { sliceCodePoints } from './slice-code-points.ts'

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
