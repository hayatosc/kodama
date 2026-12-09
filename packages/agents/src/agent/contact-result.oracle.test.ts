/**
 * Code-point walk oracle for UTF-8 truncation of a contact result.
 * @module
 */
import { describe, expect, it } from 'vite-plus/test'
import { MAX_CONTACT_RESULT_BYTES } from '../extensions.ts'
import { boundedContactResult } from './contact.service.ts'

const max = MAX_CONTACT_RESULT_BYTES
const encoder = new TextEncoder()

/** Keep a code point only when its UTF-8 encoding still fits in `maxBytes`. */
function walk(text: string, maxBytes: number): string {
  let out = ''
  let used = 0
  for (const char of text) {
    const size = encoder.encode(char).byteLength
    if (used + size > maxBytes) break
    out += char
    used += size
  }
  return out
}

function expectBound(text: string): void {
  const result = boundedContactResult('succeeded', text)
  const bytes = encoder.encode(text).byteLength
  expect(result.text).toBe(walk(text, max))
  expect(result.truncated).toBe(bytes > max)
  expect(encoder.encode(result.text).byteLength).toBeLessThanOrEqual(max)
  expect(result.artifactIds).toEqual([])
}

describe('contact result bytes', () => {
  it('matches a code-point walk at the UTF-8 boundary', () => {
    const tails = ['', 'a', 'é', '語', '😀', '…', '👩‍💻']
    expectBound('')
    expectBound('é'.repeat(10))
    expectBound('a'.repeat(max))
    expectBound('a'.repeat(max + 1))
    for (const tail of tails) {
      for (let back = 0; back <= 8; back++) {
        expectBound(`${'a'.repeat(max - back)}${tail}tail`)
        expectBound(`${'語'.repeat(4)}${'a'.repeat(Math.max(0, max - back - 12))}${tail}`)
      }
    }
  })
})
