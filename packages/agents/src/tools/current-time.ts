import { obj, opt, str } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import { isTimezone, localTime } from '../lib/timezone.ts'

export const currentTimeTool = defineTool({
  name: 'current_time',
  description:
    'Read the current date, weekday and time in an IANA time zone, or in UTC without one. Never convert between time zones yourself.',
  parameters: obj({ timezone: opt(str({ maxLength: 100 })) }, { open: true }),
  replay: 'safe',
  execute: async ({ timezone }) => {
    const now = Date.now()
    const text =
      timezone && isTimezone(timezone) ? localTime(now, timezone) : new Date(now).toISOString()
    return { output: [{ type: 'text', text }] }
  },
})
