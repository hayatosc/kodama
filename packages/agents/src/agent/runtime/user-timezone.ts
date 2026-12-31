import { comingDates, isTimezone, localDate, nearMonths } from '../../lib/timezone.ts'

const TIMEZONE_KEY = 'kodama:user-timezone'

/** An unknown zone must not stop the message that carries it. */
export function rememberTimezone(storage: DurableObjectStorage, timezone: string): void {
  if (storage.kv.get<string>(TIMEZONE_KEY) === timezone) return
  if (isTimezone(timezone)) storage.kv.put(TIMEZONE_KEY, timezone)
}

export const userTimezone = (storage: DurableObjectStorage): string | undefined =>
  storage.kv.get<string>(TIMEZONE_KEY)

export function timezoneSection(
  storage: DurableObjectStorage,
  now: number,
  canLookUpDates: boolean,
): string {
  const timezone = userTimezone(storage)
  const today = localDate(now, timezone ?? 'UTC')
  const coming = comingDates(now, timezone ?? 'UTC').join('; ')
  const weekdays = canLookUpDates
    ? 'Get the weekday of any other date from current_time with dates, and never write one from memory.'
    : 'Leave out the weekday of any date that is neither listed here nor given by the user.'
  const date = `Today is ${today}. The next days are ${coming}. ${nearMonths(now, timezone ?? 'UTC')} Your training data is older, so use this date when you search for or judge anything recent. ${weekdays} A date without a year means the next one to come: take it so without asking which year.`
  return timezone
    ? `${date} The user's time zone is ${timezone}. Give every date and time in it, without naming the zone, and pass it to reservations${canLookUpDates ? ', and to current_time when you need it,' : ''} unless the user names another one.`
    : date
}
