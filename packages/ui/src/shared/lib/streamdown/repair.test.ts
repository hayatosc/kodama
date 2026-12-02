/**
 * Checks the repair of Markdown cut off mid-stream and how far it settles.
 *
 * @module
 */

import { describe, expect, test } from 'vite-plus/test'
import { repair, settle } from './repair.js'

describe('repair', () => {
  test('closes marks cut off at the end', () => {
    expect(repair(undefined, '**太字').repaired).toBe('**太字**')
    expect(repair(undefined, '`code').repaired).toBe('`code`')
    expect(repair(undefined, '完成した文。').repaired).toBe('完成した文。')
  })

  test('repairs only after the settled start of a text that grew', () => {
    const settled = settle(repair(undefined, 'a\n\nb\n\nc\n\nd'), ['a\n\n', 'b\n\n', 'c\n\n', 'd'])
    expect(settled.stableLength).toBe(6)
    const next = repair(settled, 'a\n\nb\n\nc\n\nd **e')
    expect(next.stableLength).toBe(6)
    expect(next.repaired).toBe('a\n\nb\n\nc\n\nd **e**')
  })

  test('starts over when the text changed rather than grew', () => {
    const settled = settle(repair(undefined, 'a\n\nb\n\nc\n\nd'), ['a\n\n', 'b\n\n', 'c\n\n', 'd'])
    expect(repair(settled, 'x\n\ny').stableLength).toBe(0)
  })
})

describe('settle', () => {
  test('stops before a block that may hold math or an open backtick', () => {
    const blocks = ['a\n\n', '$x$\n\n', 'c\n\n', 'd\n\n', 'e']
    const state = repair(undefined, blocks.join(''))
    expect(settle(state, blocks).stableLength).toBe(3)
  })

  test('does not settle a text that needed repair', () => {
    const state = repair(undefined, 'a\n\nb\n\nc\n\n**d')
    expect(settle(state, ['a\n\n', 'b\n\n', 'c\n\n', '**d']).stableLength).toBe(0)
  })
})
