import { AttachmentFilename, AttachmentIds } from './attachments.ts'
import * as v from 'valibot'
import { AGENT_KINDS, AGENT_STATUSES } from './control-plane/db.ts'
import { AvatarChoiceSchema } from './avatar.ts'
import { HandoffRewriteSchema } from './events.ts'
import { AGENT_REF_PATTERN, UUID_PATTERN } from './lib/uuid.ts'
import { MAX_ARTIFACT_BYTES } from './contracts.ts'
import { WORKSPACE_MENTION_LIMIT } from './protocol.ts'
import type {
  ApplyAgentPresetRequest,
  ChangeWorkspaceMembersRequest,
  CreateAgentFromPresetRequest,
  CreateWorkspaceRequest,
  HandoffConfirmRequest,
  HandoffDismissRequest,
  HandoffProposalInput,
  HandoffRetryRequest,
  HandoffUpdateRequest,
  IngestEventRequest,
  RenameAgentRequest,
  ResolveDeferredCallRequest,
  SendMessageRequest,
  UpdateWorkspaceRequest,
  WorkspaceHistoryQuery,
  WorkspaceLifecycleRequest,
  WorkspaceDiscoveryQuery,
  WorkspaceListFilter,
  WorkspaceMarkReadRequest,
  WorkspaceRetryRequest,
  WorkspaceSendRequest,
  SetWorkspaceMemberParticipationRequest,
  WorkspaceSubscribeOptions,
  WorkspaceStopRequest,
  WorkStartRequest,
  WorkFollowUpRequest,
  WorkControlRequest,
  WorkApprovalDecisionRequest,
  WorkAnswerRequest,
} from './protocol.ts'

const ID_PATTERN = /^[a-zA-Z0-9_-]+$/

export function parseInput<const TSchema extends v.GenericSchema>(
  schema: TSchema,
  value: unknown,
): v.InferOutput<TSchema> {
  const result = v.safeParse(schema, value, { abortEarly: true })
  if (result.success) return result.output
  throw new TypeError(result.issues[0].message)
}

function idSchema(name: string, maxLength: number) {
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

const workspaceNameMessage = 'name must contain 1–100 characters and cannot be blank'

const WorkspaceNameSchema = v.pipe(
  v.string(workspaceNameMessage),
  v.check((name) => name.trim().length > 0, workspaceNameMessage),
  v.maxLength(100, workspaceNameMessage),
)

const WORKSPACE_INSTRUCTIONS_MAX_LENGTH = 8_000
const workspaceInstructionsMessage = `instructions must contain at most ${WORKSPACE_INSTRUCTIONS_MAX_LENGTH} characters`

const WorkspaceInstructionsSchema = v.pipe(
  v.string(workspaceInstructionsMessage),
  v.maxLength(WORKSPACE_INSTRUCTIONS_MAX_LENGTH, workspaceInstructionsMessage),
)

const WORKSPACE_MEMBER_LIMIT = 50
const workspaceMembersMessage = `memberIds must contain 1–${WORKSPACE_MEMBER_LIMIT} unique agent IDs`

const WorkspaceMemberIdsSchema = v.pipe(
  v.array(AgentIdSchema, workspaceMembersMessage),
  v.minLength(1, workspaceMembersMessage),
  v.maxLength(WORKSPACE_MEMBER_LIMIT, workspaceMembersMessage),
  v.check((ids) => new Set(ids).size === ids.length, workspaceMembersMessage),
)

export const ExtensionIdSchema = idSchema('extension ID', 128)

export const ArtifactIdsSchema = v.pipe(v.array(ExtensionIdSchema), v.maxLength(100))

export const ArtifactUploadSchema = v.strictObject({
  filename: AttachmentFilename,
  mediaType: v.pipe(v.string(), v.minLength(1), v.maxLength(255), v.regex(/^[\x20-\x7e]+$/)),
  bytes: v.pipe(
    v.instance(Uint8Array),
    v.check((bytes) => bytes.byteLength <= MAX_ARTIFACT_BYTES, 'Artifact exceeds byte limit'),
  ),
})

export const ExtensionPageSchema = v.strictObject({
  cursor: v.optional(ExtensionIdSchema),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)), 50),
})

export const NotificationQuerySchema = v.strictObject({
  before: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
  unreadOnly: v.optional(v.boolean(), false),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)), 50),
})

export const HistoryQuerySchema = v.strictObject({
  before: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)), 100),
})

export const ScheduledTaskQuerySchema = v.strictObject({
  state: v.optional(v.picklist(['open', 'active', 'paused', 'completed', 'cancelled', 'failed'])),
  cursor: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
})

export const ManageScheduledTaskSchema = v.strictObject({
  taskId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  operation: v.picklist(['pause', 'resume', 'cancel']),
})

export const MemoryIdSchema = v.pipe(v.string(), v.minLength(1), v.maxLength(100))

export const ReviseMemorySchema = v.strictObject({
  memoryId: MemoryIdSchema,
  content: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(2_000)),
  expected: v.pipe(v.string(), v.maxLength(2_000)),
})

export const MemoryQuerySchema = v.strictObject({
  kind: v.optional(v.picklist(['fact', 'instruction', 'event', 'task'])),
  before: v.optional(MemoryIdSchema),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)), 50),
})

export const WorkspaceMemoryQuerySchema = v.strictObject({
  kind: v.optional(v.picklist(['fact', 'instruction', 'event', 'task'])),
  before: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)), 50),
})

export const WorkspaceMemoryMutationSchema = v.strictObject({
  requestId: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
  action: v.picklist(['correct', 'delete', 'move']),
  memoryId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  revision: v.pipe(v.number(), v.integer(), v.minValue(1)),
  content: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(2_000))),
  kind: v.optional(v.picklist(['fact', 'instruction', 'event', 'task'])),
  importance: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  scope: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
})

export const WorkspaceMemorySourceOpenSchema = v.strictObject({
  memoryId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
})

export const NotificationReadSchema = v.strictObject({
  seq: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
})

const AuditTime = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(0),
  v.maxValue(Number.MAX_SAFE_INTEGER),
)

export const AuditQuerySchema = v.pipe(
  v.strictObject({
    targetId: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(200))),
    action: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(200))),
    source: v.optional(v.picklist(['operator', 'system'])),
    from: v.optional(AuditTime),
    to: v.optional(AuditTime),
    search: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(200))),
    before: v.optional(
      v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(Number.MAX_SAFE_INTEGER)),
    ),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(200)), 50),
  }),
  v.check(
    (query) => query.from === undefined || query.to === undefined || query.from <= query.to,
    'Audit time range must be ordered',
  ),
)

const UsageDaySchema = v.pipe(
  v.string(),
  v.regex(/^\d{4}-\d{2}-\d{2}$/),
  v.check((day) => {
    const date = new Date(`${day}T00:00:00.000Z`)
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day
  }, 'Usage dates must be valid UTC days'),
)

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

const refMessage =
  'Unknown agent name; expected its exact name, its UUID or a unique UUID prefix of at least 4 characters'

const AgentRefSchema = v.pipe(
  v.string(refMessage),
  v.toLowerCase(),
  v.regex(AGENT_REF_PATTERN, refMessage),
)

const displayNameMessage = 'displayName must contain 1–100 characters and cannot be blank'

export const DisplayNameSchema = v.pipe(
  v.string(displayNameMessage),
  v.check((name) => name.trim().length > 0, displayNameMessage),
  v.maxLength(100, displayNameMessage),
)

export const RenameAgentSchema = v.strictObject({
  displayName: DisplayNameSchema,
}) satisfies v.GenericSchema<unknown, RenameAgentRequest>

export const SetMainAgentSchema = v.object({
  agentId: AgentIdSchema,
  expectedAgentId: v.optional(AgentIdSchema),
  expectedGeneration: v.pipe(v.number(), v.integer(), v.minValue(0)),
})

export const SetAgentAvatarSchema = v.nullable(AvatarChoiceSchema)

export const VersionSchema = v.pipe(
  v.number('version must be a positive integer'),
  v.integer('version must be a positive integer'),
  v.minValue(1, 'version must be a positive integer'),
)

const ExpectedVersionSchema = v.pipe(
  v.number('expectedVersion must be a non-negative integer'),
  v.integer('expectedVersion must be a non-negative integer'),
  v.minValue(0, 'expectedVersion must be a non-negative integer'),
)

const CommentSchema = v.optional(v.pipe(v.string(), v.maxLength(500)))
export const RequestIdSchema = idSchema('requestId', 128)

export const WorkspaceFileUploadSchema = v.strictObject({
  requestId: RequestIdSchema,
  filename: AttachmentFilename,
  mediaType: v.pipe(v.string(), v.minLength(1), v.maxLength(255), v.regex(/^[\x20-\x7e]+$/)),
  bytes: v.pipe(
    v.instance(Uint8Array),
    v.check((bytes) => bytes.byteLength <= MAX_ARTIFACT_BYTES, 'File exceeds byte limit'),
  ),
})
export const WorkspaceFileDeleteSchema = v.strictObject({
  requestId: RequestIdSchema,
  fileId: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
})
export const WorkspaceDmImportSchema = v.strictObject({
  requestId: RequestIdSchema,
  agentId: AgentIdSchema,
  artifactId: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
})
export const WorkspaceFileListQuerySchema = v.strictObject({
  before: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(200))),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100))),
})

export const CreateAgentSchema = v.strictObject(
  {
    requestId: RequestIdSchema,
    displayName: DisplayNameSchema,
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

const MESSAGE_CONTENT_MAX_LENGTH = 16_000
const contentMessage = `content must contain 1–${MESSAGE_CONTENT_MAX_LENGTH} characters and cannot be blank`

export const TimezoneSchema = v.pipe(v.string(), v.minLength(1), v.maxLength(100))

const SendMessageRequestSchema = v.object(
  {
    requestId: RequestIdSchema,
    expectedVersion: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
    sessionMode: v.optional(v.picklist(['resume', 'new'])),
    content: v.pipe(
      v.string(contentMessage),
      v.maxLength(MESSAGE_CONTENT_MAX_LENGTH, contentMessage),
    ),
    attachmentIds: v.optional(AttachmentIds),
    handoffRewrite: v.optional(HandoffRewriteSchema),
    whenBusy: v.optional(
      v.picklist(
        ['followUp', 'steer', 'interrupt'],
        'whenBusy must be followUp, steer, or interrupt',
      ),
    ),
    timezone: v.optional(TimezoneSchema),
  },
  'Expected a message with requestId and content',
) satisfies v.GenericSchema<unknown, SendMessageRequest>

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

const ResolveDeferredCallSchema = v.strictObject({
  selected: v.optional(
    v.pipe(
      v.array(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(7))),
      v.minLength(1),
      v.maxLength(8),
    ),
  ),
  approvalId: v.pipe(v.string(), v.regex(UUID_PATTERN, 'approvalId must be a lowercase UUID v7')),
  decision: v.picklist(['approve', 'deny']),
  scope: v.optional(v.picklist(['once', 'session', 'always'])),
  agentPermissions: v.optional(v.picklist(['standard', 'ask', 'web'])),
  agentAvatar: v.optional(AvatarChoiceSchema),
  note: v.optional(v.pipe(v.string(), v.maxLength(1_000))),
}) satisfies v.GenericSchema<unknown, ResolveDeferredCallRequest>

export function parseAgentId(value: unknown): string {
  return parseInput(AgentIdSchema, value)
}

export function parseAgentRef(value: unknown): string {
  return parseInput(AgentRefSchema, value)
}

export function parseRequestId(value: unknown): string {
  return parseInput(RequestIdSchema, value)
}

export function parseMessage(value: unknown): SendMessageRequest {
  const message = parseInput(SendMessageRequestSchema, value)
  if (!message.content.trim() && !message.attachmentIds) throw new TypeError(contentMessage)
  return message
}

export function parseIngestEvent(value: unknown): IngestEventRequest {
  return parseInput(IngestEventSchema, value)
}

export function parseResolveDeferredCall(value: unknown): ResolveDeferredCallRequest {
  return parseInput(ResolveDeferredCallSchema, value)
}

const presetIdMessage = 'presetId must contain 1–64 lowercase letters, digits, or hyphens'
export const PresetIdSchema = v.pipe(
  v.string(presetIdMessage),
  v.regex(/^[a-z0-9-]{1,64}$/, presetIdMessage),
)

export const CreateAgentFromPresetSchema = v.strictObject({
  requestId: RequestIdSchema,
  presetId: PresetIdSchema,
  displayName: v.optional(DisplayNameSchema),
  timezone: v.optional(TimezoneSchema),
}) satisfies v.GenericSchema<unknown, CreateAgentFromPresetRequest>

export const ApplyAgentPresetSchema = v.strictObject({
  requestId: RequestIdSchema,
  presetId: PresetIdSchema,
  timezone: v.optional(TimezoneSchema),
}) satisfies v.GenericSchema<unknown, ApplyAgentPresetRequest>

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
        v.maxLength(MESSAGE_CONTENT_MAX_LENGTH, contentMessage),
      ),
      context: v.optional(v.pipe(v.string(), v.maxLength(4000))),
      fileIds: v.optional(AttachmentIds),
      mentions: v.optional(WorkspaceMentionsSchema),
      everyone: v.optional(v.boolean()),
      replyToMessageId: v.optional(WorkspaceMessageIdSchema),
      timezone: v.optional(TimezoneSchema),
    },
    'Expected requestId and content',
  ),
  v.check(
    (input) => input.content.trim().length > 0 || (input.fileIds?.length ?? 0) > 0,
    contentMessage,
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

const HandoffNewWorkspaceInputSchema = v.strictObject({
  name: WorkspaceNameSchema,
  instructions: v.optional(WorkspaceInstructionsSchema),
  memberIds: v.optional(WorkspaceMemberIdsSchema),
})

const HandoffCandidateIdsSchema = v.pipe(
  v.array(WorkspaceIdSchema),
  v.maxLength(5, 'workspaceIds must contain at most 5 candidates'),
)

const HandoffSummarySchema = v.optional(v.pipe(v.string(), v.trim(), v.maxLength(1000)))

const HandoffProposalFields = {
  action: v.picklist(['open', 'send']),
  requestText: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(4000)),
  summary: HandoffSummarySchema,
  workspaceIds: v.optional(HandoffCandidateIdsSchema),
  selectedWorkspaceId: v.optional(WorkspaceIdSchema),
  newWorkspace: v.optional(HandoffNewWorkspaceInputSchema),
}

export const HandoffProposalInputSchema = v.strictObject(
  HandoffProposalFields,
) satisfies v.GenericSchema<unknown, HandoffProposalInput>

export const HandoffUpdateRequestSchema = v.strictObject({
  expectedRevision: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  action: v.optional(v.picklist(['open', 'send'])),
  requestText: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(4000))),
  summary: HandoffSummarySchema,
  workspaceIds: v.optional(HandoffCandidateIdsSchema),
  selectedWorkspaceId: v.optional(WorkspaceIdSchema),
  newWorkspace: v.optional(HandoffNewWorkspaceInputSchema),
}) satisfies v.GenericSchema<unknown, HandoffUpdateRequest>

export const HandoffConfirmRequestSchema = v.strictObject({
  expectedRevision: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
  selectedWorkspaceId: v.optional(WorkspaceIdSchema),
  explicitInput: v.optional(v.boolean()),
}) satisfies v.GenericSchema<unknown, HandoffConfirmRequest>

export const HandoffDismissRequestSchema = v.strictObject({
  expectedRevision: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
}) satisfies v.GenericSchema<unknown, HandoffDismissRequest>

export const HandoffRetryRequestSchema = v.strictObject({
  expectedRevision: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
}) satisfies v.GenericSchema<unknown, HandoffRetryRequest>

export const HandoffKeySchema = v.pipe(v.string(), v.minLength(1), v.maxLength(500))

/** One-off and recurring work share the request form, so they accept the same attachments. */
const WorkInputIdsSchema = v.pipe(
  v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  v.maxLength(50),
)

export const WorkStartSchema = v.strictObject({
  requestId: v.pipe(v.string(), v.minLength(1), v.maxLength(128), v.regex(/^[A-Za-z0-9_-]+$/)),
  workspaceId: WorkspaceIdSchema,
  sourceMessageId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  assigneeAgentId: AgentIdSchema,
  title: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(200)),
  context: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(8_000))),
  inputIds: v.optional(WorkInputIdsSchema),
  allowedTools: v.optional(
    v.pipe(
      v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(64))),
      v.maxLength(32),
      v.check((tools) => new Set(tools).size === tools.length),
    ),
  ),
}) satisfies v.GenericSchema<unknown, WorkStartRequest>

export const WorkFollowUpSchema = v.strictObject({
  requestId: v.pipe(v.string(), v.minLength(1), v.maxLength(128), v.regex(/^[A-Za-z0-9_-]+$/)),
  content: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(16_000)),
  mode: v.picklist(['followUp', 'steer']),
}) satisfies v.GenericSchema<unknown, WorkFollowUpRequest>

export const WorkControlSchema = v.strictObject({
  requestId: v.pipe(v.string(), v.minLength(1), v.maxLength(128), v.regex(/^[A-Za-z0-9_-]+$/)),
}) satisfies v.GenericSchema<unknown, WorkControlRequest>

export const WorkApprovalDecisionSchema = v.strictObject({
  requestId: v.pipe(v.string(), v.minLength(1), v.maxLength(128), v.regex(/^[A-Za-z0-9_-]+$/)),
  approvalId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  decision: v.picklist(['approve', 'deny']),
  scope: v.optional(v.literal('work')),
  note: v.optional(v.pipe(v.string(), v.maxLength(1000))),
}) satisfies v.GenericSchema<unknown, WorkApprovalDecisionRequest>

export const WorkAnswerSchema = v.strictObject({
  requestId: v.pipe(v.string(), v.minLength(1), v.maxLength(128), v.regex(/^[A-Za-z0-9_-]+$/)),
  approvalId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  selected: v.optional(v.array(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(20)))),
}) satisfies v.GenericSchema<unknown, WorkAnswerRequest>

export const WorkScheduleCreateSchema = v.strictObject({
  requestId: RequestIdSchema,
  workspaceId: WorkspaceIdSchema,
  sourceMessageId: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
  assigneeAgentId: AgentIdSchema,
  title: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(200)),
  context: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(8_000))),
  inputIds: v.optional(WorkInputIdsSchema),
  allowedTools: v.optional(
    v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(100))), v.maxLength(20)),
  ),
  everySeconds: v.pipe(v.number(), v.integer(), v.minValue(60), v.maxValue(31_536_000)),
  startAt: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
  maxExecutions: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100))),
})

export const WorkScheduleControlSchema = v.strictObject({
  requestId: RequestIdSchema,
  action: v.picklist(['pause', 'resume', 'cancel']),
})
