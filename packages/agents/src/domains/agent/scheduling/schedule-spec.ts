import * as v from 'valibot'
import {
  ScheduleRuleSchema,
  ScheduleSchema,
  type Schedule,
  type ScheduleRule,
} from '../../../protocol/schedules.ts'
import { cronTime, parseCron, validateCronZone } from './cron.ts'

export { ScheduleSchema, ScheduleRuleSchema }
export type { Schedule, ScheduleRule }
export type ScheduleSpec = ScheduleRule

const YEAR_MS = 365 * 86_400_000

export function scheduleDate(value: string): number {
  if (
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
      value,
    )
  )
    throw new TypeError('schedule_date: expected RFC3339 with an explicit offset')
  try {
    return Temporal.Instant.from(value).epochMilliseconds
  } catch {
    throw new TypeError('schedule_date: invalid calendar date')
  }
}

export function normalizeSchedule(input: Schedule, now: number): ScheduleSpec {
  input = v.parse(ScheduleSchema, input)
  let spec: ScheduleSpec
  if (input.kind === 'once') {
    const hasRunAt = input.run_at !== undefined
    const hasDelay = input.delay_seconds !== undefined
    if (hasRunAt === hasDelay) {
      throw new TypeError('schedule_once: provide exactly one of run_at or delay_seconds')
    }
    const start =
      input.run_at !== undefined
        ? scheduleDate(input.run_at)
        : now + (input.delay_seconds ?? 0) * 1000
    spec = { kind: 'once', start }
  } else {
    const start =
      input.start_at === undefined
        ? now + (input.kind === 'interval' ? input.every_seconds * 1000 : 1)
        : scheduleDate(input.start_at)
    const end = input.end_at === undefined ? undefined : scheduleDate(input.end_at)
    if (end !== undefined && end <= start) throw new TypeError('schedule_end: must follow start')
    if (input.kind === 'interval')
      spec = {
        kind: 'interval',
        start,
        every: input.every_seconds * 1000,
        ...(end === undefined ? {} : { end }),
      }
    else {
      const expression = input.expression.trim().replace(/\s+/g, ' ')
      parseCron(expression)
      validateCronZone(input.timezone)
      spec = {
        kind: 'cron',
        start,
        expression,
        timezone: input.timezone,
        ...(end === undefined ? {} : { end }),
      }
    }
  }
  if (spec.start <= now || spec.start > now + YEAR_MS)
    throw new TypeError('schedule_start: must be future and within 365 days')
  if (nextAfter(spec, spec.start - 1) === undefined)
    throw new TypeError('schedule_empty: no occurrence within bounds')
  return spec
}

function cronAt(
  spec: Extract<ScheduleSpec, { kind: 'cron' }>,
  at: number,
  forward: boolean,
): number | undefined {
  return cronTime(
    spec.expression,
    spec.timezone,
    forward ? Math.max(spec.start, at + 1) : spec.start,
    Math.min(spec.end === undefined ? Infinity : spec.end - 1, forward ? Infinity : at - 1),
    forward,
  )
}

export function nextAfter(spec: ScheduleSpec, after: number): number | undefined {
  if (spec.kind === 'once') return spec.start > after ? spec.start : undefined
  if (spec.kind === 'cron') return cronAt(spec, Math.max(after, spec.start - 1), true)
  const at =
    spec.start + Math.max(0, Math.floor((after - spec.start) / spec.every) + 1) * spec.every
  return spec.end === undefined || at < spec.end ? at : undefined
}

export function latestAtOrBefore(spec: ScheduleSpec, now: number): number | undefined {
  if (now < spec.start) return undefined
  if (spec.kind === 'once') return spec.start
  const upper = Math.min(now, spec.end === undefined ? now : spec.end - 1)
  if (upper < spec.start) return undefined
  if (spec.kind === 'cron') return cronAt(spec, upper + 1, false)
  return spec.start + Math.floor((upper - spec.start) / spec.every) * spec.every
}
