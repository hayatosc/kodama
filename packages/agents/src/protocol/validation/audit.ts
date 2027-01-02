import * as v from 'valibot'

const AuditTime = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(0),
  v.maxValue(Number.MAX_SAFE_INTEGER),
)

export const AuditQuerySchema = v.pipe(
  v.strictObject({
    targetId: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(200))),
    action: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(200))),
    source: v.optional(v.picklist(['operator', 'system'])),
    from: v.optional(AuditTime),
    to: v.optional(AuditTime),
    search: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(200))),
    before: v.optional(
      v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(Number.MAX_SAFE_INTEGER)),
    ),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(200)), 50),
  }),
  v.check(
    (query) => query.from === undefined || query.to === undefined || query.from <= query.to,
    'Audit time range must be ordered',
  ),
)
