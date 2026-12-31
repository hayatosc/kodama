import { arr, obj, opt, str } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import { countDays, japaneseHoliday } from '../lib/japanese-holidays.ts'
import { comingDates, isTimezone, localTime, nearMonths, weekdayOf } from '../lib/timezone.ts'

const JAPAN = 'Asia/Tokyo'
const MOST_COUNTED_MS = 5 * 366 * 86_400_000

function dayLine(date: string, isInJapan: boolean): string {
  const weekday = weekdayOf(date)
  const holiday = weekday && isInJapan ? japaneseHoliday(date) : undefined
  return `${date}: ${weekday ?? 'not a date'}${holiday ? ` (holiday in Japan: ${holiday})` : ''}`
}

function countLine(from: string, to: string, isInJapan: boolean): string {
  if (!weekdayOf(from) || !weekdayOf(to)) return 'count needs two dates as YYYY-MM-DD'
  if (from > to || Date.parse(to) - Date.parse(from) > MOST_COUNTED_MS)
    return 'count needs from before to, at most five years apart'
  const { days, weekdays, holidays, yearEnd } = countDays(from, to)
  const counted = `${from} to ${to}: ${days} days, ${weekdays} weekdays`
  if (!isInJapan) return counted
  const working = weekdays - holidays
  const closed = yearEnd
    ? `, ${working - yearEnd} for the many companies that close from December 29 to January 3 (tell the user both)`
    : ''
  return `${counted}, ${working} weekdays without holidays in Japan${closed}`
}

export interface TimeQuestion {
  timezone?: string | undefined
  dates?: string[] | undefined
  count?: { from?: string | undefined; to: string } | undefined
}

export function readTime({ timezone, dates = [], count }: TimeQuestion, now: number): string {
  const zone = timezone && isTimezone(timezone) ? timezone : undefined
  const isInJapan = zone === JAPAN
  const tomorrow = `${comingDates(now, zone ?? 'UTC')[0]} UTC`
  return [
    zone ? localTime(now, zone) : new Date(now).toISOString(),
    nearMonths(now, zone ?? 'UTC'),
    ...dates.map((date) => dayLine(date, isInJapan)),
    ...(count
      ? [
          countLine(
            count.from ?? new Date(tomorrow).toISOString().slice(0, 10),
            count.to,
            isInJapan,
          ),
        ]
      : []),
  ].join('\n')
}

export const currentTimeTool = defineTool({
  name: 'current_time',
  description:
    'Read the current date, weekday and time in an IANA time zone, or in UTC without one. Not needed before a reservation, which refuses a time that has passed and says what time it is, nor before code that works out the dates itself: today and the coming dates are already given to you. Never convert between time zones yourself. Pass dates as YYYY-MM-DD to get their weekdays, and in Asia/Tokyo whether they are holidays: look up every weekday you write that is not already given to you, since remembered ones are often wrong. Never count days yourself: count gives the days, weekdays (Monday to Friday) and, in Asia/Tokyo, weekdays without holidays up to a date, which is included. It begins with tomorrow; give from only to begin with another date.',
  parameters: obj(
    {
      timezone: opt(str({ maxLength: 100 })),
      dates: opt(arr(str({ maxLength: 10 }), { maxItems: 31 })),
      count: opt(
        obj({ from: opt(str({ maxLength: 10 })), to: str({ maxLength: 10 }) }, { open: true }),
      ),
    },
    { open: true },
  ),
  replay: 'safe',
  execute: async (asked) => ({
    output: [{ type: 'text', text: readTime(asked, Date.now()) }],
  }),
})
