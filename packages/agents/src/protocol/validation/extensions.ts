import * as v from 'valibot'
import { idSchema } from './common.ts'

export const ExtensionIdSchema = idSchema('extension ID', 128)

export const ExtensionPageSchema = v.strictObject({
  cursor: v.optional(ExtensionIdSchema),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)), 50),
})
