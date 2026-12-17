import { it } from 'vite-plus/test'

export type Rng = () => number

export interface Gen<T> {
  draw: (rng: Rng) => T
  map: <U>(f: (value: T) => U) => Gen<U>
}

export interface LengthOptions {
  minLength?: number
  maxLength?: number
}

export interface IntOptions {
  min: number
  max: number
}

export interface Property {
  gens: readonly Gen<unknown>[]
  check: (...args: readonly unknown[]) => unknown
}

const DISCARD = Symbol('property-discard')

function makeGen<T>(draw: (rng: Rng) => T): Gen<T> {
  return { draw, map: (f) => makeGen((rng) => f(draw(rng))) }
}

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

function drawInt(rng: Rng, bounds: IntOptions): number {
  return bounds.min + Math.floor(rng() * (bounds.max - bounds.min + 1))
}

function drawLength(rng: Rng, opts: LengthOptions | undefined): number {
  return drawInt(rng, { min: opts?.minLength ?? 0, max: opts?.maxLength ?? 4 })
}

export function constant<const T>(value: T): Gen<T> {
  return makeGen(() => value)
}

export function constantFrom<const T>(...values: readonly T[]): Gen<T> {
  return makeGen((rng) => {
    const value = values[Math.floor(rng() * values.length)]
    if (value === undefined) throw new TypeError('constantFrom needs at least one value')
    return value
  })
}

export function int(bounds: IntOptions): Gen<number> {
  return makeGen((rng) => drawInt(rng, bounds))
}

export function bool(): Gen<boolean> {
  return makeGen((rng) => rng() < 0.5)
}

export function array<T>(elem: Gen<T>, opts?: LengthOptions): Gen<T[]> {
  return makeGen((rng) => {
    const length = drawLength(rng, opts)
    const out: T[] = []
    for (let index = 0; index < length; index += 1) out.push(elem.draw(rng))
    return out
  })
}

export function stringOf(unit: Gen<string>, opts?: LengthOptions): Gen<string> {
  return array(unit, opts).map((parts) => parts.join(''))
}

type ValueOf<G> = G extends Gen<infer T> ? T : never

export function oneOf<const Bs extends readonly Gen<unknown>[]>(
  branches: Bs,
): Gen<ValueOf<Bs[number]>>
export function oneOf(branches: readonly Gen<unknown>[]): Gen<unknown> {
  return makeGen((rng) => {
    const branch = branches[Math.floor(rng() * branches.length)]
    if (branch === undefined) throw new TypeError('oneOf needs at least one generator')
    return branch.draw(rng)
  })
}

export function option<T>(elem: Gen<T>): Gen<T | null> {
  return makeGen((rng) => (rng() < 0.2 ? null : elem.draw(rng)))
}

export function tuple<A>(first: Gen<A>): Gen<[A]>
export function tuple<A, B>(first: Gen<A>, second: Gen<B>): Gen<[A, B]>
export function tuple<A, B, C>(first: Gen<A>, second: Gen<B>, third: Gen<C>): Gen<[A, B, C]>
export function tuple<A, B, C, D>(
  first: Gen<A>,
  second: Gen<B>,
  third: Gen<C>,
  fourth: Gen<D>,
): Gen<[A, B, C, D]>
export function tuple(...gens: readonly Gen<unknown>[]): Gen<unknown> {
  return makeGen((rng) => gens.map((gen) => gen.draw(rng)))
}

export type InferRecord<S extends Record<string, Gen<unknown>>> = {
  [K in keyof S]: S[K] extends Gen<infer T> ? T : never
}

export function record<S extends Record<string, Gen<unknown>>>(shape: S): Gen<InferRecord<S>>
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

export function assume(condition: boolean): void {
  if (!condition) throw DISCARD
}

function isGen(value: unknown): value is Gen<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'draw' in value &&
    typeof value.draw === 'function'
  )
}

export function property<A>(gen: Gen<A>, check: (value: A) => unknown): Property
export function property<A, B>(
  first: Gen<A>,
  second: Gen<B>,
  check: (a: A, b: B) => unknown,
): Property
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

function seedFor(name: string): number {
  let hash = 0x811c9dc5
  for (const char of name) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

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
