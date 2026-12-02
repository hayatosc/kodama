/**
 * Completes Markdown cut off mid-stream with remend, so a half-written `**bold` or link renders as
 * it will once complete rather than as raw marks. Ported from Streamdown 2.8.1 (Apache-2.0, see
 * `LICENSE` here): once leading blocks are settled, only the text after them is repaired again.
 *
 * @module
 */

import remend from 'remend'

/** The blocks at the end that more text can still change, so they never count as settled. */
const UNSETTLED_BLOCKS = 2

const MATH = /\$|\\[([]/
const BACKTICK_RUNS = /`+/g
const WHITESPACE = /\s/

/** A repaired text and the length of its start that no later text changes. */
export type Repair = {
  input: string
  repaired: string
  stableLength: number
}

/** Repairs `input`, reusing the settled start of the last repair when the text only grew. */
export function repair(previous: Repair | undefined, input: string): Repair {
  const stableLength =
    previous !== undefined &&
    !input.includes('\r') &&
    input.length >= previous.input.length &&
    input.startsWith(previous.input)
      ? previous.stableLength
      : 0
  const repaired =
    stableLength > 0
      ? input.slice(0, stableLength) + remend(input.slice(stableLength))
      : remend(input)
  return { input, repaired, stableLength }
}

/** Whether the block is one closed code fence, whose contents remend leaves alone. */
function isClosedFence(block: string): boolean {
  let start = 0
  while (block[start] === ' ' && start < 3) start += 1
  const marker = block[start]
  if (marker !== '`' && marker !== '~') return false
  let open = start
  while (block[open] === marker) open += 1
  if (open - start < 3) return false
  let end = block.length
  while (end > 0 && WHITESPACE.test(block[end - 1] ?? '')) end -= 1
  const lastLine = block.lastIndexOf('\n', end - 1) + 1
  if (lastLine < start + 3) return false
  let close = lastLine
  while (block[close] === ' ' && close - lastLine < 3) close += 1
  let closeEnd = close
  while (block[closeEnd] === marker) closeEnd += 1
  return closeEnd === end && closeEnd - close >= open - start
}

/** Whether the block may hold math, which remend repairs across blocks. */
function mayHoldMath(block: string): boolean {
  return block.includes('$$') || (MATH.test(block) && !isClosedFence(block))
}

/** Whether a run of backticks is left open, so inline code could still swallow later text. */
function hasOpenBackticks(block: string): boolean {
  if (!block.includes('`') || isClosedFence(block)) return false
  const runs = new Map<number, number>()
  for (const [run] of block.matchAll(BACKTICK_RUNS)) {
    runs.set(run.length, (runs.get(run.length) ?? 0) + 1)
  }
  return [...runs.values()].some((count) => count % 2 === 1)
}

/**
 * Moves the settled length past the blocks that repair cannot change any more: all but the last
 * two, up to the first that holds math or an open backtick run. Only a text that needed no repair
 * settles, so the settled start is the text as written.
 */
export function settle(state: Repair, blocks: readonly string[]): Repair {
  if (state.repaired !== state.input || state.input.includes('\r')) return state
  let length = 0
  let stableLength = state.stableLength
  for (const block of blocks.slice(0, Math.max(0, blocks.length - UNSETTLED_BLOCKS))) {
    length += block.length
    if (length <= state.stableLength) continue
    if (mayHoldMath(block) || hasOpenBackticks(block)) break
    stableLength = length
  }
  return stableLength === state.stableLength ? state : { ...state, stableLength }
}
