/**
 * Minute-walk oracle for `cronTime` across DST gaps, overlaps, and 30-minute offsets.
 * @module
 */
import { Temporal } from '../lib/temporal.ts'
import { describe, expect, it } from 'vite-plus/test'
import { cronTime, parseCron } from './cron.ts'
import type { CronFields } from './cron.ts'

const DAY_MS = 86_400_000

/** One window on each side of a 2026 transition, plus a zone with no transition. */
const windows = [
  { zone: 'UTC', start: '2026-06-15T00:00:00Z' },
  { zone: 'America/New_York', start: '2026-03-07T12:00:00Z' },
  { zone: 'America/New_York', start: '2026-10-31T12:00:00Z' },
  { zone: 'Europe/London', start: '2026-03-28T00:00:00Z' },
  { zone: 'Europe/London', start: '2026-10-24T00:00:00Z' },
  { zone: 'Australia/Lord_Howe', start: '2026-04-04T00:00:00Z' },
  { zone: 'Australia/Lord_Howe', start: '2026-10-03T00:00:00Z' },
  { zone: 'Pacific/Auckland', start: '2026-04-04T00:00:00Z' },
  { zone: 'Pacific/Auckland', start: '2026-09-26T00:00:00Z' },
  { zone: 'America/Sao_Paulo', start: '2026-02-14T00:00:00Z' },
  { zone: 'America/Sao_Paulo', start: '2026-10-17T00:00:00Z' },
] as const

const expressions = [
  '* * * * *',
  '0 * * * *',
  '30 1 * * *',
  '0 2 * * *',
  '*/15 0-3 * * *',
  '0 0 * * 0',
  '15,45 1,2 * * *',
] as const

function matches(fields: CronFields, local: Temporal.PlainDateTime): boolean {
  return (
    fields.minutes.includes(local.minute) &&
    fields.hours.includes(local.hour) &&
    fields.days.includes(local.day) &&
    fields.months.includes(local.month) &&
    fields.weekdays.includes(local.dayOfWeek % 7)
  )
}

/** Every real wall minute in the window. Overlaps keep the earlier instant; gaps are skipped. */
function walk(
  expression: string,
  zone: string,
  lower: number,
  upper: number,
  forward: boolean,
): number | undefined {
  const fields = parseCron(expression)
  const start = Temporal.Instant.fromEpochMilliseconds(lower).toZonedDateTimeISO(zone)
  const end = Temporal.Instant.fromEpochMilliseconds(upper).toZonedDateTimeISO(zone)
  let local = start
    .toPlainDateTime()
    .with({ second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 })
  const last = end
    .toPlainDateTime()
    .with({ second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 })
  const found: number[] = []
  for (;;) {
    const zoned = local.toZonedDateTime(zone, { disambiguation: 'earlier' })
    if (zoned.toPlainDateTime().equals(local)) {
      const at = zoned.epochMilliseconds
      if (at >= lower && at <= upper && matches(fields, local)) found.push(at)
    }
    if (Temporal.PlainDateTime.compare(local, last) >= 0) break
    local = local.add({ minutes: 1 })
  }
  return forward ? found[0] : found[found.length - 1]
}

function compare(expression: string, zone: string, lower: number, upper: number): void {
  expect(cronTime(expression, zone, lower, upper, true), `${zone} ${expression} forward`).toBe(
    walk(expression, zone, lower, upper, true),
  )
  expect(cronTime(expression, zone, lower, upper, false), `${zone} ${expression} backward`).toBe(
    walk(expression, zone, lower, upper, false),
  )
}

describe('cron minute walk', () => {
  it('matches a brute-force walk across DST gaps and overlaps', () => {
    for (const { zone, start } of windows) {
      const lower = Date.parse(start)
      for (const expression of expressions) {
        compare(expression, zone, lower, lower + 2 * DAY_MS)
        compare(expression, zone, lower + 90_000, lower + DAY_MS + 90_000)
      }
    }
  }, 60_000)
})
