type Moment = number | string | Date

const pad = (value: number) => String(value).padStart(2, '0')

export function calendarDaysBetween(earlier: Date, later: Date): number {
  const start = new Date(earlier.getFullYear(), earlier.getMonth(), earlier.getDate())
  const end = new Date(later.getFullYear(), later.getMonth(), later.getDate())
  return Math.round((end.getTime() - start.getTime()) / 86_400_000)
}

export function formatClock(at: Moment): string {
  const time = new Date(at)
  return `${pad(time.getHours())}:${pad(time.getMinutes())}`
}

export function formatDay(at: Moment, now: Date = new Date()): string {
  const time = new Date(at)
  const year = time.getFullYear() === now.getFullYear() ? '' : `${time.getFullYear()}/`
  return `${year}${time.getMonth() + 1}/${time.getDate()}`
}

export function formatDayTime(at: Moment, now?: Date): string {
  return `${formatDay(at, now)} ${formatClock(at)}`
}
