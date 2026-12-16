/**
 * Minimal seeded property-testing harness for this repo's tests: generators draw from a
 * deterministic PRNG, failures are shrunk greedily toward a minimal counterexample, and
 * `PBT_SEED=<seed>` replays the same search. `PBT_PROFILE=nightly` raises the trial count.
 *
 * @module
 */
import { it } from 'vite-plus/test'

/** A source of uniform numbers in [0, 1). */
export type Rng = () => number

/** A generator of values, drawn from a seeded RNG. */
export interface Gen<T> {
  draw: (rng: Rng) => T
  map: <U>(f: (value: T) => U) => Gen<U>
}

/** Bounds for collection lengths. */
export interface LengthOptions {
  minLength?: number
  maxLength?: number
}

/** Inclusive integer bounds. */
export interface IntOptions {
  min: number
  max: number
}

/** A property under test: generators plus a check that throws on a counterexample. */
export interface Property {
  gens: readonly Gen<unknown>[]
  check: (...args: readonly unknown[]) => unknown
}

const DISCARD = Symbol('property-discard')

/** Make a generator from a draw function. */
function makeGen<T>(draw: (rng: Rng) => T): Gen<T> {
  return { draw, map: (f) => makeGen((rng) => f(draw(rng))) }
}

/** A deterministic PRNG (mulberry32) over unsigned 32-bit seeds. */
export function seededRng(seed: number): Rng {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Draw an integer in the inclusive bounds. */
function drawInt(rng: Rng, bounds: IntOptions): number {
  return bounds.min + Math.floor(rng() * (bounds.max - bounds.min + 1))
}

/** Draw a collection length in the inclusive bounds, defaulting to 0..4. */
function drawLength(rng: Rng, opts: LengthOptions | undefined): number {
  return drawInt(rng, { min: opts?.minLength ?? 0, max: opts?.maxLength ?? 4 })
}

/** A generator that always draws the same value. */
export function constant<const T>(value: T): Gen<T> {
  return makeGen(() => value)
}

/** A generator that draws one of the given values. */
export function constantFrom<const T>(...values: readonly T[]): Gen<T> {
  return makeGen((rng) => {
    const value = values[Math.floor(rng() * values.length)]
    if (value === undefined) throw new TypeError('constantFrom needs at least one value')
    return value
  })
}

/** A generator of integers in the inclusive bounds. */
export function int(bounds: IntOptions): Gen<number> {
  return makeGen((rng) => drawInt(rng, bounds))
}

/** A generator of booleans. */
export function bool(): Gen<boolean> {
  return makeGen((rng) => rng() < 0.5)
}

/** A generator of arrays drawn element-wise. */
export function array<T>(elem: Gen<T>, opts?: LengthOptions): Gen<T[]> {
  return makeGen((rng) => {
    const length = drawLength(rng, opts)
    const out: T[] = []
    for (let index = 0; index < length; index += 1) out.push(elem.draw(rng))
    return out
  })
}

/** A generator of strings joined from drawn units. */
export function stringOf(unit: Gen<string>, opts?: LengthOptions): Gen<string> {
  return array(unit, opts).map((parts) => parts.join(''))
}

/** The value a generator draws. */
type ValueOf<G> = G extends Gen<infer T> ? T : never

/** A generator that draws one of the given generators' values. */
export function oneOf<const Bs extends readonly Gen<unknown>[]>(
  branches: Bs,
): Gen<ValueOf<Bs[number]>>
/** A generator that draws one of the given generators' values. */
export function oneOf(branches: readonly Gen<unknown>[]): Gen<unknown> {
  return makeGen((rng) => {
    const branch = branches[Math.floor(rng() * branches.length)]
    if (branch === undefined) throw new TypeError('oneOf needs at least one generator')
    return branch.draw(rng)
  })
}

/** A generator that sometimes draws null instead of the value. */
export function option<T>(elem: Gen<T>): Gen<T | null> {
  return makeGen((rng) => (rng() < 0.2 ? null : elem.draw(rng)))
}

/** Draw a tuple from per-position generators. */
export function tuple<A>(first: Gen<A>): Gen<[A]>
/** Draw a tuple from per-position generators. */
export function tuple<A, B>(first: Gen<A>, second: Gen<B>): Gen<[A, B]>
/** Draw a tuple from per-position generators. */
export function tuple<A, B, C>(first: Gen<A>, second: Gen<B>, third: Gen<C>): Gen<[A, B, C]>
/** Draw a tuple from per-position generators. */
export function tuple<A, B, C, D>(
  first: Gen<A>,
  second: Gen<B>,
  third: Gen<C>,
  fourth: Gen<D>,
): Gen<[A, B, C, D]>
export function tuple(...gens: readonly Gen<unknown>[]): Gen<unknown> {
  return makeGen((rng) => gens.map((gen) => gen.draw(rng)))
}

/** The values a record of generators draws, keyed like the shape. */
export type InferRecord<S extends Record<string, Gen<unknown>>> = {
  [K in keyof S]: S[K] extends Gen<infer T> ? T : never
}

/** Draw a record from per-key generators. */
export function record<S extends Record<string, Gen<unknown>>>(shape: S): Gen<InferRecord<S>>
/** Draw a record from per-key generators. */
export function record(shape: Record<string, Gen<unknown>>): Gen<unknown> {
  return makeGen((rng) => {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(shape)) {
      const gen = shape[key]
      if (gen !== undefined) out[key] = gen.draw(rng)
    }
    return out
  })
}

/** A generator of arrays with no repeated key. */
export function uniqueArray<T>(
  elem: Gen<T>,
  opts: LengthOptions & { by?: (value: T) => unknown } = {},
): Gen<T[]> {
  return makeGen((rng) => {
    const target = drawLength(rng, opts)
    const seen = new Set<string>()
    const out: T[] = []
    let attempts = 0
    while (out.length < target && attempts < 1000) {
      attempts += 1
      const value = elem.draw(rng)
      const key = JSON.stringify(opts.by === undefined ? value : opts.by(value))
      if (seen.has(key)) continue
      seen.add(key)
      out.push(value)
    }
    return out
  })
}

/** Discard the current draw when the input is outside the property's domain. */
export function assume(condition: boolean): void {
  if (!condition) throw DISCARD
}

/** Whether a value is a generator. */
function isGen(value: unknown): value is Gen<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'draw' in value &&
    typeof value.draw === 'function'
  )
}

/** Declare a property from one generator and its check. */
export function property<A>(gen: Gen<A>, check: (value: A) => unknown): Property
/** Declare a property from two generators and its check. */
export function property<A, B>(
  first: Gen<A>,
  second: Gen<B>,
  check: (a: A, b: B) => unknown,
): Property
/** Declare a property from its generators and its check. */
export function property(...all: readonly unknown[]): Property {
  const check = all[all.length - 1]
  if (typeof check !== 'function') throw new TypeError('property needs a check function')
  const gens: Gen<unknown>[] = []
  for (const gen of all.slice(0, -1)) {
    if (!isGen(gen)) throw new TypeError('property needs generators before the check')
    gens.push(gen)
  }
  return { gens, check: (...args) => Reflect.apply(check, undefined, args) }
}

/** Deep-clone JSON-shaped values; anything else is returned as-is. */
function deepClone(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => deepClone(entry))
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value)) {
      const entry = Object.getOwnPropertyDescriptor(value, key)?.value
      if (entry !== undefined) out[key] = deepClone(entry)
    }
    return out
  }
  return value
}

/** Distinct candidates distinct from the value itself. */
function distinct(value: unknown, candidates: readonly unknown[]): unknown[] {
  const seen = new Set<string>()
  const out: unknown[] = []
  for (const candidate of candidates) {
    const key = JSON.stringify(candidate)
    if (key === JSON.stringify(value) || seen.has(key)) continue
    seen.add(key)
    out.push(candidate)
  }
  return out
}

/** Simpler variants of a value, including simplifications inside it. */
function variants(value: unknown): unknown[] {
  if (typeof value === 'number') {
    return distinct(value, [0, 1, Math.trunc(value / 2), value - 1].filter(Number.isFinite))
  }
  if (typeof value === 'string') {
    return distinct(value, ['', value.slice(0, Math.ceil(value.length / 2)), value.slice(0, -1)])
  }
  if (typeof value === 'boolean') return distinct(value, [false])
  if (Array.isArray(value)) {
    const out: unknown[] = [[]]
    if (value.length > 1) out.push(value.slice(0, -1))
    for (let index = 0; index < value.length; index += 1) {
      for (const candidate of variants(value[index])) {
        const copy = [...value]
        copy[index] = candidate
        out.push(copy)
      }
    }
    return distinct(value, out)
  }
  if (typeof value === 'object' && value !== null) {
    const out: unknown[] = []
    for (const key of Object.keys(value)) {
      const entry = Object.getOwnPropertyDescriptor(value, key)?.value
      for (const candidate of variants(entry)) {
        const copy: Record<string, unknown> = {}
        for (const other of Object.keys(value)) {
          const otherEntry = Object.getOwnPropertyDescriptor(value, other)?.value
          if (otherEntry !== undefined) copy[other] = otherEntry
        }
        copy[key] = candidate
        out.push(copy)
      }
    }
    return distinct(value, out)
  }
  return []
}

/**
 * Whether running the property on these arguments fails an assertion. Other errors (for
 * example a shrunk draw missing a field the check destructures) do not count: only a real
 * assertion failure is a counterexample worth shrinking toward.
 */
async function isFailure(property: Property, args: readonly unknown[]): Promise<boolean> {
  try {
    const cloned = deepClone(args)
    if (!Array.isArray(cloned)) return false
    await property.check(...cloned)
    return false
  } catch (error) {
    return error instanceof Error && error.name === 'AssertionError'
  }
}

/** Greedily shrink failing arguments toward simpler counterexamples. */
async function shrink(property: Property, args: readonly unknown[]): Promise<unknown[]> {
  let current = [...args]
  let improved = true
  let rounds = 0
  while (improved && rounds < 100) {
    improved = false
    rounds += 1
    for (let index = 0; index < current.length && !improved; index += 1) {
      for (const candidate of variants(current[index])) {
        const trial = [...current]
        trial[index] = candidate
        if (await isFailure(property, trial)) {
          current = trial
          improved = true
          break
        }
      }
    }
  }
  return current
}

/** FNV-1a hash of a name, as the default seed for its search. */
function seedFor(name: string): number {
  let hash = 0x811c9dc5
  for (const char of name) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** Registered generator functions, in the shape the tests draw from. */
export const gen = {
  constant,
  constantFrom,
  int,
  bool,
  array,
  stringOf,
  tuple,
  record,
  oneOf,
  option,
  uniqueArray,
}

/** Run a property as one test: seeded trials, then shrinking on the first failure. */
export function propTest(name: string, prop: Property): void {
  it(name, async () => {
    const runs = process.env.PBT_PROFILE === 'nightly' ? 1000 : 100
    const seedText = process.env.PBT_SEED
    const seed = seedText !== undefined && /^\d+$/.test(seedText) ? Number(seedText) : seedFor(name)
    const rng = seededRng(seed)
    let completed = 0
    let attempts = 0
    while (completed < runs && attempts < runs * 50) {
      attempts += 1
      const args = prop.gens.map((gen) => gen.draw(rng))
      try {
        await prop.check(...args)
        completed += 1
      } catch (error) {
        if (error === DISCARD) continue
        const minimal = await shrink(prop, args)
        const detail = error instanceof Error ? error.message : String(error)
        throw new Error(
          `${name} failed after ${completed} passing trials (seed ${seed})\n` +
            `Minimal counterexample: ${JSON.stringify(minimal)}\n` +
            `Failure: ${detail}\n` +
            `Replay: PBT_SEED=${seed} vitest run -t '${name}$'`,
          { cause: error },
        )
      }
    }
    if (completed < runs) throw new Error(`${name}: only ${completed}/${runs} trials ran`)
  })
}
