import { gen, propTest, property } from '../../../testing/property.ts'
import { expect, describe, it } from 'vite-plus/test'
import { latestAtOrBefore, nextAfter } from './schedule-spec.ts'
import type { ScheduleSpec } from './schedule-spec.ts'

const ORIGIN = 1_700_000_000_000

const specAndTime = gen
  .record({
    every: gen.constantFrom(60_000, 61_000, 3_600_000, 86_400_000),
    startSteps: gen.int({ min: 0, max: 5 }),
    startOffset: gen.int({ min: -1, max: 999 }),
    endSteps: gen.option(gen.int({ min: 1, max: 6 })),
    timeSteps: gen.int({ min: -2, max: 10 }),
    timeOffset: gen.int({ min: -1, max: 1 }),
  })
  .map(({ every, startSteps, startOffset, endSteps, timeSteps, timeOffset }) => {
    const start = ORIGIN + startSteps * every + startOffset
    const spec: ScheduleSpec = {
      kind: 'interval',
      start,
      every,
      ...(endSteps === null ? {} : { end: start + endSteps * every }),
    }
    return { spec, start, every, at: start + timeSteps * every + timeOffset }
  })

propTest(
  'nextAfter returns the tick that inverts around it',
  property(specAndTime, ({ spec, start, every, at }) => {
    const next = nextAfter(spec, at)
    if (next === undefined) {
      expect(spec.kind === 'interval' && spec.end !== undefined).toBe(true)
      return
    }
    expect(next > at, 'next strictly after').toBe(true)
    expect(next >= start, 'next at or after start').toBe(true)
    expect((next - start) % every, 'next on the anchored progression').toBe(0)
    if (spec.kind === 'interval' && spec.end !== undefined)
      expect(next < spec.end, 'next before exclusive end').toBe(true)
    expect(latestAtOrBefore(spec, next), 'latest at next is next').toBe(next)
    expect(nextAfter(spec, next - 1), 'next before next is next').toBe(next)
    const before = latestAtOrBefore(spec, next - 1)
    expect(before === undefined || before <= at, 'previous tick at or before input').toBe(true)
  }),
)

propTest(
  'latestAtOrBefore returns the tick that inverts around it',
  property(specAndTime, ({ spec, start, every, at }) => {
    const latest = latestAtOrBefore(spec, at)
    if (latest === undefined) {
      expect(at < start, 'no tick at or before input means input precedes start').toBe(true)
      return
    }
    expect(latest <= at, 'latest at or before input').toBe(true)
    expect(latest >= start, 'latest at or after start').toBe(true)
    expect((latest - start) % every, 'latest on the anchored progression').toBe(0)
    if (spec.kind === 'interval' && spec.end !== undefined)
      expect(latest < spec.end, 'latest before exclusive end').toBe(true)
    expect(nextAfter(spec, latest - 1), 'next before latest is latest').toBe(latest)
    const after = nextAfter(spec, latest)
    expect(after === undefined || after > at, 'following tick after input or none').toBe(true)
  }),
)

function interval(start: number, every: number, end?: number): ScheduleSpec {
  return { kind: 'interval', start, every, ...(end === undefined ? {} : { end }) }
}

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
