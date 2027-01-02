import * as v from 'valibot'

export const MemoryQuerySchema = v.strictObject({
  kind: v.optional(v.picklist(['fact', 'instruction', 'event', 'task'])),
  before: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)), 50),
})

export const WorkspaceMemoryQuerySchema = v.strictObject({
  kind: v.optional(v.picklist(['fact', 'instruction', 'event', 'task'])),
  before: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)), 50),
})

export const WorkspaceMemoryMutationSchema = v.strictObject({
  requestId: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
  action: v.picklist(['correct', 'delete', 'move']),
  memoryId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  revision: v.pipe(v.number(), v.integer(), v.minValue(1)),
  content: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(2_000))),
  kind: v.optional(v.picklist(['fact', 'instruction', 'event', 'task'])),
  importance: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  scope: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
})

export const WorkspaceMemorySourceOpenSchema = v.strictObject({
  memoryId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
})
