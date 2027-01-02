import * as v from 'valibot'

export const ScheduledTaskQuerySchema = v.strictObject({
  state: v.optional(v.picklist(['open', 'active', 'paused', 'completed', 'cancelled', 'failed'])),
  cursor: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
})
