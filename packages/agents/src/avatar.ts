import * as v from 'valibot'

export const AVATAR_COLORS = [
  'orange',
  'yellow',
  'green',
  'teal',
  'sky',
  'blue',
  'violet',
  'plum',
  'pink',
  'red',
  'brown',
] as const

export const AVATAR_PLUMAGES = ['capped', 'longTailedTit', 'chick', 'whitehead', 'barnOwl'] as const

export const AVATAR_ACCESSORIES = [
  'none',
  'tuft',
  'leaf',
  'flower',
  'ribbon',
  'bowTie',
  'mortarboard',
  'beret',
  'strawHat',
  'headphones',
] as const

export interface AvatarChoice {
  color?: (typeof AVATAR_COLORS)[number]
  plumage?: (typeof AVATAR_PLUMAGES)[number]
  accessory?: (typeof AVATAR_ACCESSORIES)[number]
}

export const AvatarChoiceSchema = v.strictObject({
  color: v.optional(v.picklist(AVATAR_COLORS)),
  plumage: v.optional(v.picklist(AVATAR_PLUMAGES)),
  accessory: v.optional(v.picklist(AVATAR_ACCESSORIES)),
}) satisfies v.GenericSchema<unknown, AvatarChoice>

export function parseStoredAvatar(json: string | null): AvatarChoice | null {
  return json === null ? null : v.parse(AvatarChoiceSchema, JSON.parse(json))
}
