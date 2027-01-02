import * as v from 'valibot'
import { MESSAGE_CONTENT_MAX_LENGTH } from '../chat.ts'
import { UUID_PATTERN } from '../../shared/uuid.ts'

const ID_PATTERN = /^[a-zA-Z0-9_-]+$/

export function parseInput<const TSchema extends v.GenericSchema>(
  schema: TSchema,
  value: unknown,
): v.InferOutput<TSchema> {
  const result = v.safeParse(schema, value, { abortEarly: true })
  if (result.success) return result.output
  throw new TypeError(result.issues[0].message)
}

export function idSchema(name: string, maxLength: number) {
  const message = `${name} must contain 1–${maxLength} letters, digits, underscores or hyphens`
  return v.pipe(v.string(message), v.maxLength(maxLength, message), v.regex(ID_PATTERN, message))
}

const providerIdMessage = 'provider must be a lowercase provider ID'

export const ProviderIdSchema = v.pipe(
  v.string(providerIdMessage),
  v.regex(/^[a-z][a-z0-9-]{0,63}$/, providerIdMessage),
)

const agentIdMessage = 'agentId must be a lowercase UUID v7'

export const AgentIdSchema = v.pipe(v.string(agentIdMessage), v.regex(UUID_PATTERN, agentIdMessage))

const workspaceIdMessage = 'workspaceId must be a lowercase UUID v7'

export const WorkspaceIdSchema = v.pipe(
  v.string(workspaceIdMessage),
  v.regex(UUID_PATTERN, workspaceIdMessage),
)

const credentialIdMessage = 'credentialId must be a lowercase UUID v7'

export const CredentialIdSchema = v.pipe(
  v.string(credentialIdMessage),
  v.regex(UUID_PATTERN, credentialIdMessage),
)

export const VersionSchema = v.pipe(
  v.number('version must be a positive integer'),
  v.integer('version must be a positive integer'),
  v.minValue(1, 'version must be a positive integer'),
)

export const ExpectedVersionSchema = v.pipe(
  v.number('expectedVersion must be a non-negative integer'),
  v.integer('expectedVersion must be a non-negative integer'),
  v.minValue(0, 'expectedVersion must be a non-negative integer'),
)

export const CommentSchema = v.optional(v.pipe(v.string(), v.maxLength(500)))
export const RequestIdSchema = idSchema('requestId', 128)

export const contentMessage = `content must contain 1–${MESSAGE_CONTENT_MAX_LENGTH} characters and cannot be blank`

export function parseRequestId(value: unknown): string {
  return parseInput(RequestIdSchema, value)
}
