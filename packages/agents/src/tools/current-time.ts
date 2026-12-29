import { arr, obj, opt, str } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import { isTimezone, localTime, weekdayOf } from '../lib/timezone.ts'

export const currentTimeTool = defineTool({
  name: 'current_time',
  description:
    'Read the current date, weekday and time in an IANA time zone, or in UTC without one. Never convert between time zones yourself. Pass dates as YYYY-MM-DD to get their weekdays: look up every weekday you write that is not already given to you, since remembered ones are often wrong.',
  parameters: obj(
    {
      timezone: opt(str({ maxLength: 100 })),
      dates: opt(arr(str({ maxLength: 10 }), { maxItems: 31 })),
    },
    { open: true },
  ),
  replay: 'safe',
  execute: async ({ timezone, dates = [] }) => {
    const now = Date.now()
    const text =
      timezone && isTimezone(timezone) ? localTime(now, timezone) : new Date(now).toISOString()
    const weekdays = dates.map((date) => `${date}: ${weekdayOf(date) ?? 'not a date'}`)
    return { output: [{ type: 'text', text: [text, ...weekdays].join('\n') }] }
  },
})
