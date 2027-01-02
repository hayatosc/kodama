import * as v from 'valibot'
import { MESSAGE_CONTENT_MAX_LENGTH } from '../chat.ts'
import {
  WORKSPACE_INSTRUCTIONS_MAX_LENGTH,
  WORKSPACE_MEMBER_LIMIT,
  WORKSPACE_MENTION_LIMIT,
  WORKSPACE_NAME_MAX_LENGTH,
} from '../workspaces.ts'
import type {
  ChangeWorkspaceMembersRequest,
  CreateWorkspaceRequest,
  SetWorkspaceMemberParticipationRequest,
  UpdateWorkspaceRequest,
  WorkspaceDiscoveryQuery,
  WorkspaceHistoryQuery,
  WorkspaceLifecycleRequest,
  WorkspaceListFilter,
  WorkspaceMarkReadRequest,
  WorkspaceRetryRequest,
  WorkspaceSendRequest,
  WorkspaceStopRequest,
  WorkspaceSubscribeOptions,
} from '../workspaces.ts'
import { UUID_PATTERN } from '../../shared/uuid.ts'
import {
  AgentIdSchema,
  contentMessage,
  parseInput,
  RequestIdSchema,
  WorkspaceIdSchema,
} from './common.ts'

const workspaceNameMessage = `name must contain 1–${WORKSPACE_NAME_MAX_LENGTH} characters and cannot be blank`

export const WorkspaceNameSchema = v.pipe(
  v.string(workspaceNameMessage),
  v.check((name) => name.trim().length > 0, workspaceNameMessage),
  v.maxLength(WORKSPACE_NAME_MAX_LENGTH, workspaceNameMessage),
)

const workspaceInstructionsMessage = `instructions must contain at most ${WORKSPACE_INSTRUCTIONS_MAX_LENGTH} characters`

export const WorkspaceInstructionsSchema = v.pipe(
  v.string(workspaceInstructionsMessage),
  v.maxLength(WORKSPACE_INSTRUCTIONS_MAX_LENGTH, workspaceInstructionsMessage),
)

const workspaceMembersMessage = `memberIds must contain 1–${WORKSPACE_MEMBER_LIMIT} unique agent IDs`

export const WorkspaceMemberIdsSchema = v.pipe(
  v.array(AgentIdSchema, workspaceMembersMessage),
  v.minLength(1, workspaceMembersMessage),
  v.maxLength(WORKSPACE_MEMBER_LIMIT, workspaceMembersMessage),
  v.check((ids) => new Set(ids).size === ids.length, workspaceMembersMessage),
)

export const CreateWorkspaceSchema = v.strictObject(
  {
    requestId: RequestIdSchema,
    name: WorkspaceNameSchema,
    instructions: v.optional(WorkspaceInstructionsSchema),
    memberIds: WorkspaceMemberIdsSchema,
  },
  'Expected requestId, name, and memberIds',
) satisfies v.GenericSchema<unknown, CreateWorkspaceRequest>

export const UpdateWorkspaceSchema = v.pipe(
  v.strictObject(
    {
      requestId: RequestIdSchema,
      name: v.optional(WorkspaceNameSchema),
      instructions: v.optional(WorkspaceInstructionsSchema),
    },
    'Expected requestId and workspace changes',
  ),
  v.check(
    (change) => change.name !== undefined || change.instructions !== undefined,
    'Expected name or instructions',
  ),
) satisfies v.GenericSchema<unknown, UpdateWorkspaceRequest>

export const ChangeWorkspaceMembersSchema = v.strictObject(
  {
    requestId: RequestIdSchema,
    memberIds: WorkspaceMemberIdsSchema,
    expectedMemberIds: v.optional(WorkspaceMemberIdsSchema),
  },
  'Expected requestId and memberIds',
) satisfies v.GenericSchema<unknown, ChangeWorkspaceMembersRequest>

export const WorkspaceLifecycleSchema = v.strictObject(
  { requestId: RequestIdSchema },
  'Expected requestId',
) satisfies v.GenericSchema<unknown, WorkspaceLifecycleRequest>

const messageIdMessage = 'messageId must be a lowercase UUID v7'

export const WorkspaceMessageIdSchema = v.pipe(
  v.string(messageIdMessage),
  v.regex(UUID_PATTERN, messageIdMessage),
)

const turnIdMessage = 'turnId must be a lowercase UUID v7'

export const WorkspaceTurnIdSchema = v.pipe(
  v.string(turnIdMessage),
  v.regex(UUID_PATTERN, turnIdMessage),
)

const workspaceMentionsMessage = `mentions must contain at most ${WORKSPACE_MENTION_LIMIT} agent IDs`

const WorkspaceMentionsSchema = v.pipe(
  v.array(AgentIdSchema, workspaceMentionsMessage),
  v.maxLength(WORKSPACE_MENTION_LIMIT, workspaceMentionsMessage),
)

export const WorkspaceParticipationSchema = v.picklist(
  ['proactive', 'normal', 'quiet', 'mentioned'],
  'Invalid participation',
)

export const SetWorkspaceMemberParticipationSchema = v.strictObject(
  {
    requestId: RequestIdSchema,
    agentId: AgentIdSchema,
    participation: WorkspaceParticipationSchema,
  },
  'Expected requestId, agentId, and participation',
) satisfies v.GenericSchema<unknown, SetWorkspaceMemberParticipationRequest>

export const WorkspaceSendSchema = v.pipe(
  v.strictObject(
    {
      requestId: RequestIdSchema,
      content: v.pipe(
        v.string(contentMessage),
        v.check((content) => content.trim().length > 0, contentMessage),
        v.maxLength(MESSAGE_CONTENT_MAX_LENGTH, contentMessage),
      ),
      context: v.optional(v.pipe(v.string(), v.maxLength(4000))),
      mentions: v.optional(WorkspaceMentionsSchema),
      everyone: v.optional(v.boolean()),
      replyToMessageId: v.optional(WorkspaceMessageIdSchema),
    },
    'Expected requestId and content',
  ),
  v.check(
    (input) => !(input.everyone === true && (input.mentions?.length ?? 0) > 0),
    'mentions and everyone cannot be combined',
  ),
) satisfies v.GenericSchema<unknown, WorkspaceSendRequest>

export const WorkspaceStopSchema = v.strictObject({
  turnId: v.optional(WorkspaceTurnIdSchema),
}) satisfies v.GenericSchema<unknown, WorkspaceStopRequest>

export const WorkspaceRetrySchema = v.strictObject(
  {
    requestId: RequestIdSchema,
    turnId: WorkspaceTurnIdSchema,
  },
  'Expected requestId and turnId',
) satisfies v.GenericSchema<unknown, WorkspaceRetryRequest>

export const WorkspaceHistoryQuerySchema = v.strictObject({
  before: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
  limit: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.maxValue(100))),
}) satisfies v.GenericSchema<unknown, WorkspaceHistoryQuery>

export const WorkspaceMarkReadSchema = v.strictObject(
  { lastReadSeq: v.pipe(v.number(), v.safeInteger(), v.minValue(0)) },
  'Expected lastReadSeq',
) satisfies v.GenericSchema<unknown, WorkspaceMarkReadRequest>

export const WorkspaceSubscribeSchema = v.strictObject({
  detail: v.optional(v.boolean()),
}) satisfies v.GenericSchema<unknown, WorkspaceSubscribeOptions>

export const WorkspaceListFilterSchema = v.strictObject({
  status: v.optional(v.picklist(['active', 'archived'])),
  query: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  memberAgentId: v.optional(AgentIdSchema),
}) satisfies v.GenericSchema<unknown, WorkspaceListFilter>

export function parseWorkspaceId(value: unknown): string {
  return parseInput(WorkspaceIdSchema, value)
}

export const WorkspaceDiscoveryQuerySchema = v.strictObject({
  query: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  status: v.optional(v.picklist(['active', 'archived'])),
  waiting: v.optional(v.boolean()),
  cursor: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(200))),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(20))),
}) satisfies v.GenericSchema<unknown, WorkspaceDiscoveryQuery>
