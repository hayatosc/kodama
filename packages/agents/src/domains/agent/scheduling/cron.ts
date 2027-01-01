export interface CronFields {
  minutes: number[]
  hours: number[]
  days: number[]
  months: number[]
  weekdays: number[]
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
    throw new TypeError('schedule_cron: five numeric fields; day-of-month or day-of-week must be *')
  return {
    minutes: fieldValues(minute, 0, 59),
    hours: fieldValues(hour, 0, 23),
    days: fieldValues(day, 1, 31),
    months: fieldValues(month, 1, 12),
    weekdays: [...new Set(fieldValues(weekday, 0, 7).map((day) => day % 7))].sort((a, b) => a - b),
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
    if (
      !fields.months.includes(date.month) ||
      !fields.days.includes(date.day) ||
      !fields.weekdays.includes(date.dayOfWeek % 7)
    )
      continue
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
