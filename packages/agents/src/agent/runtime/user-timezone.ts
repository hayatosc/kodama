import { comingDates, isTimezone, localDate } from '../../lib/timezone.ts'

const TIMEZONE_KEY = 'kodama:user-timezone'

/** An unknown zone must not stop the message that carries it. */
export function rememberTimezone(storage: DurableObjectStorage, timezone: string): void {
  if (storage.kv.get<string>(TIMEZONE_KEY) === timezone) return
  if (isTimezone(timezone)) storage.kv.put(TIMEZONE_KEY, timezone)
}

export const userTimezone = (storage: DurableObjectStorage): string | undefined =>
  storage.kv.get<string>(TIMEZONE_KEY)

export function timezoneSection(storage: DurableObjectStorage, now: number): string {
  const timezone = userTimezone(storage)
  const today = localDate(now, timezone ?? 'UTC')
  const coming = comingDates(now, timezone ?? 'UTC').join('; ')
  const date = `Today is ${today}. The next days are ${coming}. Your training data is older, so use this date when you search for or judge anything recent.`
  return timezone
    ? `${date} The user's time zone is ${timezone}. Give every date and time in it, without naming the zone, and pass it to current_time and to reservations unless the user names another one.`
    : date
}
