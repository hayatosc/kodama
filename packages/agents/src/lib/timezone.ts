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

/** The seven dates after today with their weekdays. */
export function comingDates(at: number, timeZone: string): string[] {
  const today = Date.parse(`${localDate(at, timeZone)} 00:00:00 +0000`)
  return Array.from({ length: 7 }, (_, index) => localDate(today + (index + 1) * 86_400_000, 'UTC'))
}
