export interface ItfStep {
  action: string
  picks: Record<string, boolean>
  vars: Record<string, string | number | boolean>
}

export interface ItfTrace {
  seed: number
  steps: ItfStep[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function scalar(value: unknown): string | number | boolean {
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (!isRecord(value) || typeof value['#bigint'] !== 'string')
    throw new TypeError('Unexpected ITF value')
  const parsed = Number(value['#bigint'])
  if (!Number.isSafeInteger(parsed)) throw new TypeError('Unexpected ITF integer')
  return parsed
}

function picksOf(value: unknown): Record<string, boolean> {
  if (!isRecord(value)) throw new TypeError('Unexpected ITF picks')
  const picks: Record<string, boolean> = {}
  for (const [name, pick] of Object.entries(value)) {
    if (!isRecord(pick) || (pick.tag !== 'Some' && pick.tag !== 'None'))
      throw new TypeError(`Unexpected ITF pick: ${name}`)
    if (pick.tag === 'None') continue
    if (typeof pick.value !== 'boolean') throw new TypeError(`Unexpected ITF pick: ${name}`)
    picks[name] = pick.value
  }
  return picks
}

function stepOf(value: unknown): ItfStep {
  if (!isRecord(value)) throw new TypeError('Unexpected ITF state')
  const action = value['mbt::actionTaken']
  if (typeof action !== 'string' || action.length === 0)
    throw new TypeError('Unexpected ITF action')
  const vars: Record<string, string | number | boolean> = {}
  for (const [name, variable] of Object.entries(value)) {
    if (name === '#meta' || name === 'mbt::actionTaken' || name === 'mbt::nondetPicks') continue
    const short = name.split('::').at(-1)
    if (short === undefined || short.length === 0) throw new TypeError('Unexpected ITF variable')
    vars[short] = scalar(variable)
  }
  return { action, picks: picksOf(value['mbt::nondetPicks']), vars }
}

export function readItf(document: unknown): ItfStep[] {
  if (!isRecord(document) || !Array.isArray(document.states))
    throw new TypeError('Unexpected ITF document')
  return document.states.map(stepOf)
}

function booleanRecord(value: unknown): Record<string, boolean> {
  if (!isRecord(value)) throw new TypeError('Unexpected replay picks')
  const picks: Record<string, boolean> = {}
  for (const [name, pick] of Object.entries(value)) {
    if (typeof pick !== 'boolean') throw new TypeError(`Unexpected replay pick: ${name}`)
    picks[name] = pick
  }
  return picks
}

function varsOf(value: unknown): Record<string, string | number | boolean> {
  if (!isRecord(value)) throw new TypeError('Unexpected replay state')
  const vars: Record<string, string | number | boolean> = {}
  for (const [name, variable] of Object.entries(value)) {
    if (
      typeof variable !== 'string' &&
      typeof variable !== 'number' &&
      typeof variable !== 'boolean'
    )
      throw new TypeError(`Unexpected replay variable: ${name}`)
    vars[name] = variable
  }
  return vars
}

export function itfString(step: ItfStep, name: string): string {
  const value = step.vars[name]
  if (typeof value !== 'string') throw new TypeError(`Unexpected ITF string: ${name}`)
  return value
}

export function itfBoolean(step: ItfStep, name: string): boolean {
  const value = step.vars[name]
  if (typeof value !== 'boolean') throw new TypeError(`Unexpected ITF boolean: ${name}`)
  return value
}

export function itfNumber(step: ItfStep, name: string): number {
  const value = step.vars[name]
  if (typeof value !== 'number') throw new TypeError(`Unexpected ITF number: ${name}`)
  return value
}

export function readReplayTraces(document: unknown): ItfTrace[] {
  if (!Array.isArray(document)) throw new TypeError('Unexpected replay file')
  return document.map((trace) => {
    if (!isRecord(trace) || typeof trace.seed !== 'number' || !Array.isArray(trace.steps))
      throw new TypeError('Unexpected replay trace')
    return {
      seed: trace.seed,
      steps: trace.steps.map((step) => {
        if (!isRecord(step) || typeof step.action !== 'string')
          throw new TypeError('Unexpected replay step')
        return { action: step.action, picks: booleanRecord(step.picks), vars: varsOf(step.vars) }
      }),
    }
  })
}
