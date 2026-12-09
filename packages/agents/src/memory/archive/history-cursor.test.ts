/**
 * Round-trip of history cursors against an independent base64url JSON codec.
 * @module
 */
import { describe, expect, it } from 'vite-plus/test'
import { decodeHistoryCursor, encodeHistoryCursor } from './history.ts'
import type { HistoryCursor } from './history.ts'

/** URL-safe base64 of the JSON text, with padding removed. Independent of the archive codec. */
function naiveEncode(cursor: object): string {
  return btoa(JSON.stringify(cursor)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

const cursors: HistoryCursor[] = [
  { lastAt: 0, lastEntry: 0 },
  { lastAt: 1_700_000_000_000, lastEntry: 42 },
  { lastAt: 10, lastEntry: 3, nextEntry: 0 },
  { lastAt: 10, lastEntry: 3, nextChunk: { at: 9, first: 1 } },
  { lastAt: 10, lastEntry: 3, before: 8 },
  {
    lastAt: Number.MAX_SAFE_INTEGER,
    lastEntry: Number.MAX_SAFE_INTEGER,
    nextEntry: 1,
    nextChunk: { at: 1.5, first: 0 },
    before: 0,
  },
]

describe('history cursors', () => {
  it('round-trips every optional field through the naive codec', () => {
    for (const cursor of cursors) {
      const encoded = encodeHistoryCursor(cursor)
      expect(encoded).toBe(naiveEncode(cursor))
      expect(encoded).not.toMatch(/[+/=]/)
      expect(decodeHistoryCursor(encoded)).toEqual(cursor)
      expect(decodeHistoryCursor(naiveEncode(cursor))).toEqual(cursor)
      expect(encodeHistoryCursor(decodeHistoryCursor(encoded))).toBe(encoded)
    }
  })

  it('rejects a cursor the schema does not describe', () => {
    const valid = encodeHistoryCursor({ lastAt: 1, lastEntry: 2 })
    const broken = [
      '',
      'not-json',
      naiveEncode({ lastAt: -1, lastEntry: 0 }),
      naiveEncode({ lastAt: 1.5, lastEntry: 0 }),
      naiveEncode({ lastAt: 1, lastEntry: -1 }),
      naiveEncode({ lastEntry: 1 }),
      naiveEncode({ lastAt: 1, lastEntry: 1, nextEntry: -1 }),
      naiveEncode({ lastAt: 1, lastEntry: 1, nextChunk: { at: 1, first: -1 } }),
      naiveEncode({ lastAt: 1, lastEntry: 1, before: 1.2 }),
      valid.slice(0, -2),
    ]
    for (const value of broken) {
      expect(() => decodeHistoryCursor(value)).toThrow(TypeError)
    }
  })
})
