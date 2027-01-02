import * as v from 'valibot'
import type { ApplyAgentPresetRequest, CreateAgentFromPresetRequest } from '../presets.ts'
import { DisplayNameSchema, SlugSchema } from './agents.ts'
import { RequestIdSchema } from './common.ts'

const presetIdMessage = 'presetId must contain 1–64 lowercase letters, digits, or hyphens'
export const PresetIdSchema = v.pipe(
  v.string(presetIdMessage),
  v.regex(/^[a-z0-9-]{1,64}$/, presetIdMessage),
)

export const TimezoneSchema = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(100),
  v.check((zone) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: zone })
      return true
    } catch {
      return false
    }
  }, 'timezone must be a valid IANA time zone'),
)

export const CreateAgentFromPresetSchema = v.strictObject({
  requestId: RequestIdSchema,
  presetId: PresetIdSchema,
  displayName: v.optional(DisplayNameSchema),
  slug: v.optional(SlugSchema),
  timezone: v.optional(TimezoneSchema),
}) satisfies v.GenericSchema<unknown, CreateAgentFromPresetRequest>

export const ApplyAgentPresetSchema = v.strictObject({
  requestId: RequestIdSchema,
  presetId: PresetIdSchema,
  timezone: v.optional(TimezoneSchema),
}) satisfies v.GenericSchema<unknown, ApplyAgentPresetRequest>
