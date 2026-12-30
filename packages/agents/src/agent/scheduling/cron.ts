import { isJapaneseWorkday, japaneseHoliday } from '../../lib/japanese-holidays.ts'

export const DAYS_OFF = ['skip_holidays', 'previous_workday', 'next_workday'] as const
/** What happens to a run on a national holiday of Japan, or on any day off for the workdays. */
export type DaysOff = (typeof DAYS_OFF)[number]

export interface CronFields {
  minutes: number[]
  hours: number[]
  days: number[]
  lastDay: boolean
  months: number[]
  weekdays: number[]
  monthWeekdays: { weekday: number; week: number | 'last' }[]
}

function dayValues(field: string): Pick<CronFields, 'days' | 'lastDay'> {
  const parts = field.split(',')
  const days = parts.filter((part) => part !== 'L')
  return {
    days: days.length > 0 ? fieldValues(days.join(), 1, 31) : [],
    lastDay: days.length < parts.length,
  }
}

function weekdayValues(field: string): Pick<CronFields, 'weekdays' | 'monthWeekdays'> {
  const plain: string[] = []
  const monthWeekdays: CronFields['monthWeekdays'] = []
  for (const part of field.split(',')) {
    const match = /^([0-7])(?:#([1-5])|L)$/.exec(part)
    if (match)
      monthWeekdays.push({
        weekday: Number(match[1]) % 7,
        week: match[2] === undefined ? 'last' : Number(match[2]),
      })
    else plain.push(part)
  }
  const weekdays = plain.length > 0 ? fieldValues(plain.join(), 0, 7).map((day) => day % 7) : []
  return { weekdays: [...new Set(weekdays)].sort((a, b) => a - b), monthWeekdays }
}

function isInLastDays(date: Temporal.PlainDate, days: number): boolean {
  return date.add({ days }).month !== date.month
}

function runsOn(fields: CronFields, date: Temporal.PlainDate): boolean {
  if (!fields.months.includes(date.month)) return false
  if (!fields.days.includes(date.day) && !(fields.lastDay && isInLastDays(date, 1))) return false
  const weekday = date.dayOfWeek % 7
  return (
    fields.weekdays.includes(weekday) ||
    fields.monthWeekdays.some(
      (rule) =>
        rule.weekday === weekday &&
        (rule.week === 'last' ? isInLastDays(date, 7) : rule.week === Math.ceil(date.day / 7)),
    )
  )
}

function runsOnWorkday(
  fields: CronFields,
  date: Temporal.PlainDate,
  daysOff: DaysOff | undefined,
): boolean {
  if (daysOff === undefined) return runsOn(fields, date)
  if (daysOff === 'skip_holidays')
    return runsOn(fields, date) && japaneseHoliday(date.toString()) === undefined
  if (!isJapaneseWorkday(date.toString())) return false
  const days = daysOff === 'previous_workday' ? 1 : -1
  let moved = date
  do {
    if (runsOn(fields, moved)) return true
    moved = moved.add({ days })
  } while (!isJapaneseWorkday(moved.toString()))
  return false
}

function fieldValues(field: string, minimum: number, maximum: number): number[] {
  const values = new Set<number>()
  for (const part of field.split(',')) {
    const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part)
    if (!match?.[1]) throw new TypeError('schedule_cron: invalid field')
    const base = match[1]
    const step = match[2] === undefined ? 1 : Number(match[2])
    const [first, last] = base.split('-')
    const start = base === '*' ? minimum : Number(first)
    const end =
      base === '*'
        ? maximum
        : last === undefined
          ? match[2] === undefined
            ? start
            : maximum
          : Number(last)
    if (
      !Number.isSafeInteger(step) ||
      step < 1 ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < minimum ||
      end > maximum ||
      start > end
    )
      throw new TypeError('schedule_cron: field outside bounds')
    for (let value = start; value <= end; value += step) values.add(value)
  }
  return [...values].sort((a, b) => a - b)
}

export function parseCron(expression: string): CronFields {
  const fields = expression.trim().split(/\s+/)
  const [minute, hour, day, month, weekday] = fields
  if (
    expression.length > 256 ||
    fields.length !== 5 ||
    minute === undefined ||
    hour === undefined ||
    day === undefined ||
    month === undefined ||
    weekday === undefined ||
    (day !== '*' && weekday !== '*')
  )
    throw new TypeError(
      'schedule_cron: five numeric fields; day-of-month (L for the last day) or day-of-week (2#1 for the first Tuesday, 5L for the last Friday) must be *',
    )
  return {
    minutes: fieldValues(minute, 0, 59),
    hours: fieldValues(hour, 0, 23),
    ...dayValues(day),
    months: fieldValues(month, 1, 12),
    ...weekdayValues(weekday),
  }
}

export function validateCronZone(timezone: string): void {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(timezone))
    throw new TypeError('schedule_timezone: expected an IANA zone')
  try {
    Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(timezone)
  } catch {
    throw new TypeError('schedule_timezone: expected an IANA zone')
  }
}

export function cronTime(
  expression: string,
  timezone: string,
  lower: number,
  upper: number,
  forward: boolean,
  daysOff?: DaysOff,
): number | undefined {
  const horizon = 8 * 366 * 86_400_000
  if (forward) upper = Math.min(upper, lower + horizon)
  else lower = Math.max(lower, upper - horizon)
  if (lower > upper) return undefined
  const fields = parseCron(expression)
  const first = Temporal.Instant.fromEpochMilliseconds(forward ? lower : upper)
    .toZonedDateTimeISO(timezone)
    .toPlainDate()
  const last = Temporal.Instant.fromEpochMilliseconds(forward ? upper : lower)
    .toZonedDateTimeISO(timezone)
    .toPlainDate()
  const direction = forward ? 1 : -1
  const hours = forward ? fields.hours : fields.hours.toReversed()
  const minutes = forward ? fields.minutes : fields.minutes.toReversed()
  for (
    let date = first;
    Temporal.PlainDate.compare(date, last) * direction <= 0;
    date = date.add({ days: direction })
  ) {
    if (!runsOnWorkday(fields, date, daysOff)) continue
    for (const hour of hours) {
      for (const minute of minutes) {
        const local = date.toPlainDateTime({ hour, minute })
        const zoned = local.toZonedDateTime(timezone, { disambiguation: 'earlier' })
        if (!zoned.toPlainDateTime().equals(local)) continue
        const at = zoned.epochMilliseconds
        if (at >= lower && at <= upper) return at
      }
    }
  }
  return undefined
}
