/**
 * Property tests for interval `nextAfter` / `latestAtOrBefore` inverse laws: a tick is on
 * the anchored arithmetic progression, inside the exclusive end, and each function inverts
 * the other around the tick.
 *
 * @module
 */
import { gen, propTest, property } from '../testing/property.ts'
import { expect } from 'vite-plus/test'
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
      // An unbounded interval always has a next tick; only an exclusive end can cut it off.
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
