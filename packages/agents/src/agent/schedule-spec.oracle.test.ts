/**
 * BigInt step-walk oracle for interval `nextAfter` and `latestAtOrBefore`.
 * @module
 */
import { describe, expect, it } from 'vite-plus/test'
import { latestAtOrBefore, nextAfter } from './schedule-spec.ts'
import type { ScheduleSpec } from './schedule-spec.ts'

function interval(start: number, every: number, end?: number): ScheduleSpec {
  return { kind: 'interval', start, every, ...(end === undefined ? {} : { end }) }
}

/** Next tick strictly after `after`, by adding `every` in BigInt. End is exclusive. */
function walkNext(
  start: number,
  every: number,
  end: number | undefined,
  after: number,
): number | undefined {
  let at = BigInt(start)
  const step = BigInt(every)
  const limit = BigInt(after)
  while (at <= limit) at += step
  if (end !== undefined && at >= BigInt(end)) return undefined
  return Number(at)
}

/** Latest tick at or before `now`, by the same addition, stopping before `now`. */
function walkLatest(
  start: number,
  every: number,
  end: number | undefined,
  now: number,
): number | undefined {
  if (now < start) return undefined
  const upper = Math.min(now, end === undefined ? now : end - 1)
  if (upper < start) return undefined
  let at = BigInt(start)
  const step = BigInt(every)
  const limit = BigInt(upper)
  while (at + step <= limit) at += step
  return Number(at)
}

describe('interval step walk', () => {
  it('matches BigInt addition across starts, periods, and exclusive ends', () => {
    const origin = 1_700_000_000_000
    const starts = [0, 1, 60_000, origin, origin + 123_456]
    const everys = [60_000, 61_000, 3_600_000, 86_400_000]
    const horizons = [0, 1, 2, 3, 50, 51, 1_000]
    for (const start of starts) {
      for (const every of everys) {
        for (const steps of horizons) {
          const after = start + steps * every + (steps % 5) - 1
          const ends = [undefined, start + every, start + 3 * every, start + 50 * every]
          for (const end of ends) {
            const spec = interval(start, every, end)
            expect(nextAfter(spec, after)).toBe(walkNext(start, every, end, after))
            expect(latestAtOrBefore(spec, after)).toBe(walkLatest(start, every, end, after))
            expect(nextAfter(spec, start - 1)).toBe(walkNext(start, every, end, start - 1))
            expect(latestAtOrBefore(spec, start)).toBe(walkLatest(start, every, end, start))
          }
        }
      }
    }
  })

  it('matches a long catch-up without walking it in Number', () => {
    const start = 1_700_000_000_000
    const every = 60_000
    const steps = 100_000
    const after = start + steps * every + 123
    const spec = interval(start, every)
    expect(nextAfter(spec, after)).toBe(walkNext(start, every, undefined, after))
    expect(latestAtOrBefore(spec, after)).toBe(walkLatest(start, every, undefined, after))
  })
})
