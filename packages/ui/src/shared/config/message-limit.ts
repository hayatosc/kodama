import * as v from 'valibot'

export const MESSAGE_CONTENT_MAX_LENGTH = 16_000
export const WORKSPACE_INSTRUCTIONS_MAX_LENGTH = 8_000

/** A message the composer may send: sendInput validates with the same schema. */
export const MessageContent = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.maxLength(MESSAGE_CONTENT_MAX_LENGTH),
)
