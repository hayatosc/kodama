/**
 * Property test for `sliceCodePoints`: the result is exactly the whole code points whose
 * UTF-16 range lies inside the requested half-open range.
 *
 * @module
 */
import { gen, propTest, property } from '../testing/property.ts'
import { expect } from 'vite-plus/test'
import { sliceCodePoints } from './slice-code-points.ts'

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

/** Whole code points fully inside [start, end), in UTF-16 offsets. */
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
