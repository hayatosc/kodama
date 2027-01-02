import { MESSAGE_CONTENT_MAX_LENGTH } from '@kodama/agents/protocol'
import * as v from 'valibot'

export { MESSAGE_CONTENT_MAX_LENGTH }

/** A message the composer may send: sendInput validates with the same schema. */
export const MessageContent = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.maxLength(MESSAGE_CONTENT_MAX_LENGTH),
)
