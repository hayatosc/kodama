/**
 * Property tests for `stableArgsJson`: object key order is not part of a payload's identity,
 * and stabilizing an already-stable payload changes nothing.
 *
 * @module
 */
import { gen, propTest, property } from '../testing/property.ts'
import { expect } from 'vite-plus/test'
import { stableArgsJson } from './stable-args-json.ts'

const value = gen.oneOf([
  gen.constantFrom('a', '検索', ''),
  gen.int({ min: -2, max: 10 }),
  gen.bool(),
  gen.constant(null),
  gen.array(gen.int({ min: 0, max: 3 }), { minLength: 0, maxLength: 3 }),
])
const entries = gen.uniqueArray(
  gen.tuple(gen.constantFrom('b', 'a', '10', '2', '__proto__', 'x'), value),
  {
    minLength: 0,
    maxLength: 4,
    by: ([key]) => key,
  },
)

propTest(
  'stableArgsJson ignores object key order',
  property(entries, (pairs) => {
    const forward = Object.fromEntries(pairs)
    const reversed = Object.fromEntries([...pairs].reverse())
    expect(stableArgsJson(reversed), 'reversed keys stabilize identically').toBe(
      stableArgsJson(forward),
    )
  }),
)

propTest(
  'stableArgsJson is idempotent',
  property(entries, (pairs) => {
    const once = stableArgsJson(Object.fromEntries(pairs))
    const parsed: unknown = JSON.parse(once)
    expect(stableArgsJson(parsed), 'stable payload is a fixed point').toBe(once)
  }),
)
