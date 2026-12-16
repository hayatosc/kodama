/**
 * Valibot schemas for untrusted RPC input. Every failure throws a `TypeError`, so a transport can
 * report a client error.
 *
 * @module
 */
import * as v from 'valibot'
import { validate } from 'uuid'
import { AGENT_KINDS, AGENT_STATUSES } from './control-plane/db.ts'
import { UUID_PATTERN } from './lib/uuid.ts'
import { MAX_ARTIFACT_BYTES } from './extensions.ts'
import type {
  IngestEventRequest,
  RenameAgentRequest,
  ResolveDeferredCallRequest,
  SendMessageRequest,
} from './protocol.ts'

const ID_PATTERN = /^[a-zA-Z0-9_-]+$/

/**
 * Parse untrusted input against `schema`.
 *
 * @throws {@link TypeError} With the first issue's message, when the input does not match.
 */
export function parseInput<const TSchema extends v.GenericSchema>(
  schema: TSchema,
  value: unknown,
): v.InferOutput<TSchema> {
  const result = v.safeParse(schema, value, { abortEarly: true })
  if (result.success) return result.output
  throw new TypeError(result.issues[0].message)
}

/**
 * A schema for an ID of 1 to `maxLength` letters, digits, underscores, or hyphens.
 *
 * @param name - The field name used in the error message.
 */
function idSchema(name: string, maxLength: number) {
  const message = `${name} must contain 1–${maxLength} letters, digits, underscores or hyphens`
  return v.pipe(v.string(message), v.maxLength(maxLength, message), v.regex(ID_PATTERN, message))
}

const providerIdMessage = 'provider must be a lowercase provider ID'

/** Syntactic provider ID; model availability and subscription support are separate checks. */
export const ProviderIdSchema = v.pipe(
  v.string(providerIdMessage),
  v.regex(/^[a-z][a-z0-9-]{0,63}$/, providerIdMessage),
)

const agentIdMessage = 'agentId must be a lowercase UUID v7'

/** A public agent ID: a lowercase v7 UUID. Reserved names such as `kodama:memory` fail. */
export const AgentIdSchema = v.pipe(v.string(agentIdMessage), v.regex(UUID_PATTERN, agentIdMessage))

/** Opaque extension IDs have no authority without the admitted owning agent. */
export const ExtensionIdSchema = idSchema('extension ID', 128)

/** Binary uploads accept any media type without interpreting the file's contents. */
export const ArtifactUploadSchema = v.strictObject({
  filename: v.pipe(
    v.string(),
    v.minLength(1),
    v.maxLength(255),
    v.check((name) => {
      for (const char of name)
        if (char < ' ' || char === '\u007f' || char === '/' || char === '\\') return false
      return true
    }, 'Invalid artifact filename'),
  ),
  mediaType: v.pipe(v.string(), v.minLength(1), v.maxLength(255), v.regex(/^[\x20-\x7e]+$/)),
  bytes: v.pipe(
    v.instance(Uint8Array),
    v.check((bytes) => bytes.byteLength <= MAX_ARTIFACT_BYTES, 'Artifact exceeds byte limit'),
  ),
})

/** Stable ascending ID pagination for artifact and contact lists. */
export const ExtensionPageSchema = v.strictObject({
  cursor: v.optional(ExtensionIdSchema),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)), 50),
})

/** Stable descending notification sequence pagination; unread state is agent-wide. */
export const NotificationQuerySchema = v.strictObject({
  before: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
  unreadOnly: v.optional(v.boolean(), false),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)), 50),
})

/** Filter an agent's reservations by state and continue after a task ID. */
export const ScheduledTaskQuerySchema = v.strictObject({
  state: v.optional(v.picklist(['open', 'active', 'paused', 'completed', 'cancelled', 'failed'])),
  cursor: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
})

/** Page an agent's own memories newest first, optionally of one kind. */
export const MemoryQuerySchema = v.strictObject({
  kind: v.optional(v.picklist(['fact', 'instruction', 'event', 'task'])),
  before: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)), 50),
})

/** Acknowledge one exact notification, never a model-supplied timestamp or owner. */
export const NotificationReadSchema = v.strictObject({
  seq: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
})

/** Descending audit pagination, capped independently of total retained history. */
export const AuditQuerySchema = v.strictObject({
  targetId: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(200))),
  before: v.optional(
    v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(Number.MAX_SAFE_INTEGER)),
  ),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(200)), 50),
})

const UsageDaySchema = v.pipe(
  v.string(),
  v.regex(/^\d{4}-\d{2}-\d{2}$/),
  v.check((day) => {
    const date = new Date(`${day}T00:00:00.000Z`)
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day
  }, 'Usage dates must be valid UTC days'),
)

/** Day-aligned bounded usage reads; cursors are opaque group keys. */
export const UsageQuerySchema = v.pipe(
  v.strictObject({
    agentId: v.optional(AgentIdSchema),
    from: UsageDaySchema,
    to: UsageDaySchema,
    groupBy: v.picklist(['day', 'agent', 'credential', 'model']),
    cursor: v.optional(v.pipe(v.string(), v.maxLength(1_000))),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(200)), 50),
  }),
  v.check((query) => {
    const days = (Date.parse(query.to) - Date.parse(query.from)) / 86_400_000
    return days > 0 && days <= 366
  }, 'Usage range must contain 1–366 UTC days'),
)

const slugMessage = 'slug must contain 1–48 lowercase letters, digits, or hyphens'

/** An agent's alias: 1–48 lowercase letters, digits, or hyphens, and not UUID-shaped. */
export const SlugSchema = v.pipe(
  v.string(slugMessage),
  v.regex(/^[a-z0-9-]{1,48}$/, slugMessage),
  v.check((slug) => !validate(slug), 'slug cannot be a UUID'),
)

const refMessage = 'Expected an agent UUID, slug, or UUID prefix'

/** What a person types to name an agent: a UUID, a slug, or a UUID prefix of 4 or more. */
const AgentRefSchema = v.pipe(
  v.string(refMessage),
  v.toLowerCase(),
  v.regex(/^[a-z0-9-]{1,48}$/, refMessage),
)

const displayNameMessage = 'displayName must contain 1–100 characters and cannot be blank'

/** A display name: nonblank, at most 100 characters. */
export const DisplayNameSchema = v.pipe(
  v.string(displayNameMessage),
  v.check((name) => name.trim().length > 0, displayNameMessage),
  v.maxLength(100, displayNameMessage),
)

/** A rename: at least one of the display name and the slug. */
export const RenameAgentSchema = v.pipe(
  v.strictObject(
    {
      displayName: v.optional(DisplayNameSchema),
      slug: v.optional(v.nullable(SlugSchema)),
    },
    'Expected displayName or slug',
  ),
  v.check(
    (change) => change.displayName !== undefined || change.slug !== undefined,
    'Expected displayName or slug',
  ),
) satisfies v.GenericSchema<unknown, RenameAgentRequest>

/** A version number: a positive integer. */
export const VersionSchema = v.pipe(
  v.number('version must be a positive integer'),
  v.integer('version must be a positive integer'),
  v.minValue(1, 'version must be a positive integer'),
)

/** The version an update builds on: 0 for an agent with no version yet. */
const ExpectedVersionSchema = v.pipe(
  v.number('expectedVersion must be a non-negative integer'),
  v.integer('expectedVersion must be a non-negative integer'),
  v.minValue(0, 'expectedVersion must be a non-negative integer'),
)

/** An optional comment of a version. */
const CommentSchema = v.optional(v.pipe(v.string(), v.maxLength(500)))
/** A stable request ID of 1–128 safe characters, preserved verbatim for retries. */
export const RequestIdSchema = idSchema('requestId', 128)

/** Creation input; the flow validates settings against the model catalog. */
export const CreateAgentSchema = v.strictObject(
  {
    requestId: RequestIdSchema,
    displayName: DisplayNameSchema,
    slug: v.optional(SlugSchema),
    settings: v.optional(v.unknown()),
  },
  'Expected requestId and displayName',
)

/** A configuration update with optimistic version checking. */
export const UpdateConfigSchema = v.strictObject(
  {
    requestId: RequestIdSchema,
    settings: v.unknown(),
    expectedVersion: ExpectedVersionSchema,
    comment: CommentSchema,
  },
  'Expected requestId, settings, and expectedVersion',
)

/** A rollback writes a new version from a historical version. */
export const RollbackConfigSchema = v.strictObject(
  {
    requestId: RequestIdSchema,
    toVersion: VersionSchema,
    expectedVersion: ExpectedVersionSchema,
    comment: CommentSchema,
  },
  'Expected requestId, toVersion, and expectedVersion',
)

/** Optional registry filters. */
export const ListFilterSchema = v.strictObject({
  kind: v.optional(v.picklist(AGENT_KINDS)),
  status: v.optional(v.picklist(AGENT_STATUSES)),
})

/** A page of configuration versions. */
export const HistoryPageSchema = v.strictObject({
  before: v.optional(VersionSchema),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
})

const MESSAGE_CONTENT_MAX_LENGTH = 16_000
const contentMessage = `content must contain 1–${MESSAGE_CONTENT_MAX_LENGTH} characters and cannot be blank`

/** A message: a request ID, nonblank content of at most 16,000 characters, and `whenBusy`. */
const SendMessageRequestSchema = v.object(
  {
    requestId: RequestIdSchema,
    expectedVersion: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
    content: v.pipe(
      v.string(contentMessage),
      v.check((content) => content.trim().length > 0, contentMessage),
      v.maxLength(MESSAGE_CONTENT_MAX_LENGTH, contentMessage),
    ),
    whenBusy: v.optional(
      v.picklist(
        ['followUp', 'steer', 'interrupt'],
        'whenBusy must be followUp, steer, or interrupt',
      ),
    ),
  },
  'Expected a message with requestId and content',
) satisfies v.GenericSchema<unknown, SendMessageRequest>

/** An asynchronous event ingested into the durable agent inbox before processing. */
const IngestEventSchema = v.strictObject({
  requestId: RequestIdSchema,
  source: v.picklist(['user', 'webhook', 'schedule', 'peer', 'mcp', 'approval']),
  content: v.pipe(
    v.string(contentMessage),
    v.check((content) => content.trim().length > 0, contentMessage),
    v.maxLength(MESSAGE_CONTENT_MAX_LENGTH, contentMessage),
  ),
  sessionMode: v.optional(v.picklist(['resume', 'new'])),
  whenBusy: v.optional(v.picklist(['followUp', 'steer', 'interrupt'])),
  metadata: v.optional(
    v.record(
      v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
      v.pipe(v.string(), v.maxLength(1_024)),
    ),
  ),
}) satisfies v.GenericSchema<unknown, IngestEventRequest>

/** Operator approval or denial for a deferred side-effecting tool call. */
const ResolveDeferredCallSchema = v.strictObject({
  approvalId: v.pipe(v.string(), v.regex(UUID_PATTERN, 'approvalId must be a lowercase UUID v7')),
  decision: v.picklist(['approve', 'deny']),
  agentPermissions: v.optional(v.picklist(['standard', 'ask', 'web'])),
  note: v.optional(v.pipe(v.string(), v.maxLength(1_000))),
}) satisfies v.GenericSchema<unknown, ResolveDeferredCallRequest>

/**
 * Parse a public agent ID.
 *
 * @throws {@link TypeError} When `value` is not a valid public agent ID.
 */
export function parseAgentId(value: unknown): string {
  return parseInput(AgentIdSchema, value)
}

/**
 * Parse a UUID, slug, or UUID prefix that names an agent.
 *
 * @throws {@link TypeError} When `value` cannot name an agent.
 */
export function parseAgentRef(value: unknown): string {
  return parseInput(AgentRefSchema, value)
}

/**
 * Parse a request ID.
 *
 * @throws {@link TypeError} When `value` is not a valid request ID.
 */
export function parseRequestId(value: unknown): string {
  return parseInput(RequestIdSchema, value)
}

/**
 * Parse a message to send.
 *
 * @throws {@link TypeError} When `value` is not a valid message.
 */
export function parseMessage(value: unknown): SendMessageRequest {
  return parseInput(SendMessageRequestSchema, value)
}

/**
 * Parse an asynchronous event for the agent inbox.
 *
 * @throws {@link TypeError} When `value` is not a valid event request.
 */
export function parseIngestEvent(value: unknown): IngestEventRequest {
  return parseInput(IngestEventSchema, value)
}

/**
 * Parse an operator resolution for a deferred tool call.
 *
 * @throws {@link TypeError} When `value` is not a valid resolution request.
 */
export function parseResolveDeferredCall(value: unknown): ResolveDeferredCallRequest {
  return parseInput(ResolveDeferredCallSchema, value)
}
