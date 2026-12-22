import * as v from 'valibot'
import { ACCESSORIES, PLUMAGES, WORKING_COLORS } from './avatar.js'
import type { AvatarChoice } from '@kodama/agents/protocol'

export const AvatarChoiceSchema = v.object({
  color: v.optional(v.picklist(WORKING_COLORS)),
  plumage: v.optional(v.picklist(PLUMAGES)),
  accessory: v.optional(v.picklist(ACCESSORIES)),
}) satisfies v.GenericSchema<AvatarChoice, AvatarChoice>
