import * as v from 'valibot'

export const NotificationQuerySchema = v.strictObject({
  before: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
  unreadOnly: v.optional(v.boolean(), false),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)), 50),
})

export const NotificationReadSchema = v.strictObject({
  seq: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
})
