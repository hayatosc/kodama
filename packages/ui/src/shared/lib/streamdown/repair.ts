import remend from 'remend'

const UNSETTLED_BLOCKS = 2

const MATH = /\$|\\[([]/
const BACKTICK_RUNS = /`+/g
const WHITESPACE = /\s/

export type Repair = {
  input: string
  repaired: string
  stableLength: number
}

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

function mayHoldMath(block: string): boolean {
  return block.includes('$$') || (MATH.test(block) && !isClosedFence(block))
}

function hasOpenBackticks(block: string): boolean {
  if (!block.includes('`') || isClosedFence(block)) return false
  const runs = new Map<number, number>()
  for (const [run] of block.matchAll(BACKTICK_RUNS)) {
    runs.set(run.length, (runs.get(run.length) ?? 0) + 1)
  }
  return [...runs.values()].some((count) => count % 2 === 1)
}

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
