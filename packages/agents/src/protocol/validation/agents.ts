import * as v from 'valibot'
import { validate } from 'uuid'
import { AGENT_KINDS, AGENT_STATUSES } from '../agents.ts'
import { AvatarChoiceSchema } from '../avatar.ts'
import type { RenameAgentRequest } from '../config.ts'
import {
  AgentIdSchema,
  CommentSchema,
  ExpectedVersionSchema,
  parseInput,
  RequestIdSchema,
  VersionSchema,
} from './common.ts'

const slugMessage = 'slug must contain 1–48 lowercase letters, digits, or hyphens'

export const SlugSchema = v.pipe(
  v.string(slugMessage),
  v.regex(/^[a-z0-9-]{1,48}$/, slugMessage),
  v.check((slug) => !validate(slug), 'slug cannot be a UUID'),
)

const refMessage = 'Expected an agent UUID, slug, or UUID prefix'

const AgentRefSchema = v.pipe(
  v.string(refMessage),
  v.toLowerCase(),
  v.regex(/^[a-z0-9-]{1,48}$/, refMessage),
)

const displayNameMessage = 'displayName must contain 1–100 characters and cannot be blank'

export const DisplayNameSchema = v.pipe(
  v.string(displayNameMessage),
  v.check((name) => name.trim().length > 0, displayNameMessage),
  v.maxLength(100, displayNameMessage),
)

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

export const SetMainAgentSchema = v.object({
  agentId: AgentIdSchema,
  expectedAgentId: v.optional(AgentIdSchema),
  expectedGeneration: v.pipe(v.number(), v.integer(), v.minValue(0)),
})

export const SetAgentAvatarSchema = v.nullable(AvatarChoiceSchema)

export const CreateAgentSchema = v.strictObject(
  {
    requestId: RequestIdSchema,
    displayName: DisplayNameSchema,
    slug: v.optional(SlugSchema),
    avatar: v.optional(AvatarChoiceSchema),
    settings: v.optional(v.unknown()),
  },
  'Expected requestId and displayName',
)

export const UpdateConfigSchema = v.strictObject(
  {
    requestId: RequestIdSchema,
    settings: v.unknown(),
    expectedVersion: ExpectedVersionSchema,
    comment: CommentSchema,
  },
  'Expected requestId, settings, and expectedVersion',
)

export const RollbackConfigSchema = v.strictObject(
  {
    requestId: RequestIdSchema,
    toVersion: VersionSchema,
    expectedVersion: ExpectedVersionSchema,
    comment: CommentSchema,
  },
  'Expected requestId, toVersion, and expectedVersion',
)

export const ListFilterSchema = v.strictObject({
  kind: v.optional(v.picklist(AGENT_KINDS)),
  status: v.optional(v.picklist(AGENT_STATUSES)),
})

export const HistoryPageSchema = v.strictObject({
  before: v.optional(VersionSchema),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
})

export function parseAgentId(value: unknown): string {
  return parseInput(AgentIdSchema, value)
}

export function parseAgentRef(value: unknown): string {
  return parseInput(AgentRefSchema, value)
}
