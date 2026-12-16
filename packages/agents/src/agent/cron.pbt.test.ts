/**
 * Property test for `parseCron` field expansion: wildcards, singles, ranges, steps, and
 * comma lists expand to exactly the sorted values their components describe, with weekday
 * 7 normalized to Sunday (0).
 *
 * @module
 */
import { gen, propTest, property } from '../testing/property.ts'
import { expect } from 'vite-plus/test'
import { parseCron } from './cron.ts'

interface Expanded {
  fragment: string
  expected: number[]
}

/** Ascending values from `from` to `to` by `step`, mapped and deduplicated. */
function values(
  from: number,
  to: number,
  step: number,
  mapValue: (value: number) => number,
): number[] {
  const out: number[] = []
  for (let value = from; value <= to; value += step) {
    const mapped = mapValue(value)
    if (!out.includes(mapped)) out.push(mapped)
  }
  return out.sort((a, b) => a - b)
}

/** One field drawn from its components, with the expansion those components describe. */
function field(min: number, max: number, mapValue: (value: number) => number = (value) => value) {
  return gen.oneOf([
    gen.constant('*').map((fragment) => ({ fragment, expected: values(min, max, 1, mapValue) })),
    gen.int({ min, max }).map((value) => ({
      fragment: String(value),
      expected: [mapValue(value)],
    })),
    gen.int({ min: 1, max: 10 }).map((step) => ({
      fragment: `*/${step}`,
      expected: values(min, max, step, mapValue),
    })),
    gen.tuple(gen.int({ min, max }), gen.int({ min, max })).map(([first, second]): Expanded => {
      const from = Math.min(first, second)
      const to = Math.max(first, second)
      return { fragment: `${from}-${to}`, expected: values(from, to, 1, mapValue) }
    }),
    gen
      .tuple(gen.int({ min, max }), gen.int({ min, max }), gen.int({ min: 1, max: 10 }))
      .map(([first, second, step]): Expanded => {
        const from = Math.min(first, second)
        const to = Math.max(first, second)
        return { fragment: `${from}-${to}/${step}`, expected: values(from, to, step, mapValue) }
      }),
    gen.array(gen.int({ min, max }), { minLength: 1, maxLength: 3 }).map((picked): Expanded => ({
      fragment: picked.join(','),
      expected: dedupSorted(picked, mapValue),
    })),
  ])
}

function dedupSorted(picked: number[], mapValue: (value: number) => number): number[] {
  const out: number[] = []
  for (const value of picked) {
    const mapped = mapValue(value)
    if (!out.includes(mapped)) out.push(mapped)
  }
  return out.sort((a, b) => a - b)
}

const expression = gen
  .tuple(
    field(0, 59),
    field(0, 23),
    field(1, 12),
    field(0, 7, (value) => value % 7),
  )
  .map(
    ([minute, hour, month, weekday]): { text: string; expected: ReturnType<typeof parseCron> } => ({
      text: `${minute.fragment} ${hour.fragment} * ${month.fragment} ${weekday.fragment}`,
      expected: {
        minutes: minute.expected,
        hours: hour.expected,
        days: values(1, 31, 1, (value) => value),
        months: month.expected,
        weekdays: weekday.expected,
      },
    }),
  )

propTest(
  'parseCron expands each field from its components',
  property(expression, ({ text, expected }) => {
    expect(parseCron(text), `expansion of ${text}`).toEqual(expected)
  }),
)
