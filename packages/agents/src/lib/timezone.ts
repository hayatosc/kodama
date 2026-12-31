export function isTimezone(timezone: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(timezone)) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone })
    return true
  } catch {
    return false
  }
}

/** A date with its weekday and offset, such as `Sat, 26 Dec 2026 09:00:00 +0900`. */
export function localTime(at: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'longOffset',
  }).formatToParts(at)
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((each) => each.type === type)?.value ?? ''
  const offset = /[+-]\d{2}:\d{2}/.exec(part('timeZoneName'))?.[0].replace(':', '') ?? '+0000'
  return `${part('weekday')}, ${part('day')} ${part('month')} ${part('year')} ${part('hour')}:${part('minute')}:${part('second')} ${offset}`
}

/** The date and weekday in a zone, such as `Sat, 26 Dec 2026`. */
export function localDate(at: number, timeZone: string): string {
  return localTime(at, timeZone).slice(0, 'Sat, 26 Dec 2026'.length)
}

/** The weekday of a date written as `2027-03-15`, or nothing when there is no such day. */
export function weekdayOf(date: string): string | undefined {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : Number.NaN
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== date) return undefined
  return new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(at)
}

/** The seven dates after today with their weekdays. */
export function comingDates(at: number, timeZone: string): string[] {
  const today = Date.parse(`${localDate(at, timeZone)} 00:00:00 +0000`)
  return Array.from({ length: 7 }, (_, index) => localDate(today + (index + 1) * 86_400_000, 'UTC'))
}

/** Said outright, since a model that counts on from December may skip January. */
export function nearMonths(at: number, timeZone: string): string {
  const today = new Date(`${localDate(at, timeZone)} 00:00:00 +0000`)
  const month = (offset: number) =>
    new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + offset))
      .toISOString()
      .slice(0, 7)
  return `Last month (先月) was ${month(-1)}, this month (今月) is ${month(0)}, next month (来月) is ${month(1)} and the month after (再来月) is ${month(2)}.`
}
