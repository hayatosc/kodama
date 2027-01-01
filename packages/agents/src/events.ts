import * as v from 'valibot'
import type {
  AgentEvent,
  AgentSendEvent,
  HandoffRewrite,
  HistoryPage,
  WorkspaceStreamEvent,
} from './protocol.ts'
export {
  attachedInput,
  outputArtifacts,
  AttachmentIds,
  AttachmentRef,
  AttachmentFilename,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
} from './protocol/attachments.ts'
export { sseFrames } from './shared/sse.ts'

export const HandoffRewriteSchema = v.strictObject({
  handoffKey: v.pipe(v.string(), v.minLength(1), v.maxLength(500)),
  expectedRevision: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  selectedWorkspaceId: v.optional(v.pipe(v.string(), v.uuid())),
}) satisfies v.GenericSchema<unknown, HandoffRewrite>

/**
 * Runtime contract for the agent event stream, shared by the encoder in this Worker and the
 * decoders in the UI. Nested records are validated as far as consumers read them and stay
 * loose elsewhere, so a new optional field upstream does not drop events.
 */

const Id = v.pipe(v.number(), v.integer())
const Ids = v.array(Id)
const ContentIndex = v.pipe(v.number(), v.safeInteger(), v.minValue(0))
const JsonObject = v.record(v.string(), v.unknown())

const ContentBlock = v.variant('type', [
  v.looseObject({ type: v.literal('text'), text: v.string() }),
  v.looseObject({ type: v.literal('thinking'), thinking: v.string() }),
  v.looseObject({
    type: v.pipe(
      v.string(),
      v.check((type) => type !== 'text' && type !== 'thinking'),
    ),
  }),
])

const Message = v.looseObject({
  role: v.string(),
  content: v.union([v.string(), v.array(ContentBlock)]),
})

const AssistantMessage = v.looseObject({
  role: v.literal('assistant'),
  content: v.array(ContentBlock),
})

const Entry = v.looseObject({
  id: Id,
  kind: v.string(),
  model: v.optional(v.array(Message)),
  data: v.optional(v.unknown()),
})

const QueuedItem = v.looseObject({ id: Id, mode: v.string() })

const Submission = v.looseObject({
  id: Id,
  type: v.picklist(['input', 'write', 'continue']),
  status: v.picklist(['queued', 'placed', 'done', 'unanswered']),
  requestId: v.optional(v.string()),
  entry: v.optional(Id),
  answer: v.optional(Id),
  reason: v.optional(v.string()),
})

const Usage = v.looseObject({})
const UsageState = v.looseObject({
  models: v.record(v.string(), Usage),
  tools: v.record(v.string(), Usage),
})

const ToolSlot = v.looseObject({
  callId: v.string(),
  name: v.string(),
  status: v.picklist(['pending', 'running', 'done']),
  output: v.optional(v.string()),
  entry: v.optional(Id),
})

const CompactionReason = v.picklist(['manual', 'threshold', 'overflow'])
const Retry = v.object({ at: v.number(), error: v.string() })

const ToolCall = {
  toolCallId: v.string(),
  toolName: v.string(),
  taskId: v.optional(Id),
  parentToolCallId: v.optional(v.string()),
  parentTaskId: v.optional(Id),
}

const MessageChange = v.variant('type', [
  v.looseObject({
    type: v.picklist(['text_start', 'thinking_start', 'toolcall_start', 'block']),
    contentIndex: ContentIndex,
    block: ContentBlock,
  }),
  v.looseObject({
    type: v.picklist(['text_delta', 'thinking_delta']),
    contentIndex: ContentIndex,
    delta: v.string(),
  }),
  v.looseObject({
    type: v.literal('toolcall_delta'),
    contentIndex: ContentIndex,
    path: v.array(v.union([v.string(), v.number()])),
    delta: v.string(),
  }),
  v.looseObject({ type: v.literal('message'), message: AssistantMessage }),
])

const agentEventSchemas = {
  snapshot: v.looseObject({
    type: v.literal('snapshot'),
    entries: v.array(Entry),
    before: v.optional(Id),
    run: v.optional(v.looseObject({ inputs: Ids })),
    generation: v.optional(
      v.looseObject({
        attempt: v.number(),
        message: v.optional(AssistantMessage),
        retry: v.optional(Retry),
        deferred: v.optional(v.object({ pollAt: v.number() })),
      }),
    ),
    tools: v.array(ToolSlot),
    nestedTools: v.array(v.looseObject({ callId: v.string(), parentCallId: v.string() })),
    compactions: v.array(
      v.looseObject({
        taskId: Id,
        reason: CompactionReason,
        blocking: v.boolean(),
        attempt: v.number(),
      }),
    ),
    compactionFailure: v.optional(
      v.looseObject({ taskId: Id, reason: CompactionReason, error: v.string() }),
    ),
    inbox: v.array(QueuedItem),
    agent: JsonObject,
    usage: UsageState,
  }),
  run_start: v.looseObject({ type: v.literal('run_start'), inputs: Ids }),
  run_end: v.looseObject({ type: v.literal('run_end'), inputs: Ids }),
  turn_start: v.looseObject({ type: v.literal('turn_start') }),
  turn_end: v.looseObject({ type: v.literal('turn_end') }),
  message_start: v.looseObject({ type: v.literal('message_start'), message: Message }),
  message_update: v.looseObject({
    type: v.literal('message_update'),
    usage: Usage,
    changes: v.array(MessageChange),
  }),
  message_end: v.looseObject({ type: v.literal('message_end'), entry: Entry }),
  tool_execution_start: v.looseObject({
    type: v.literal('tool_execution_start'),
    args: JsonObject,
    ...ToolCall,
  }),
  tool_execution_update: v.looseObject({
    type: v.literal('tool_execution_update'),
    output: v.optional(
      v.union([
        v.object({ set: v.string() }),
        v.object({ trimStart: v.optional(v.number()), append: v.optional(v.string()) }),
      ]),
    ),
    details: v.optional(v.unknown()),
    diagnostics: v.optional(
      v.array(
        v.looseObject({ severity: v.picklist(['info', 'warn', 'error']), message: v.string() }),
      ),
    ),
    ...ToolCall,
  }),
  tool_execution_end: v.looseObject({
    type: v.literal('tool_execution_end'),
    entry: v.optional(Entry),
    result: v.optional(v.looseObject({ taskId: Id })),
    ...ToolCall,
  }),
  inbox_update: v.looseObject({ type: v.literal('inbox_update'), items: v.array(QueuedItem) }),
  submission: v.looseObject({ type: v.literal('submission'), record: Submission }),
  auto_retry_start: v.looseObject({
    type: v.literal('auto_retry_start'),
    attempt: v.number(),
    at: v.number(),
    errorMessage: v.string(),
  }),
  auto_retry_end: v.looseObject({ type: v.literal('auto_retry_end'), attempt: v.number() }),
  deferred_poll: v.looseObject({ type: v.literal('deferred_poll'), pollAt: v.number() }),
  entry_appended: v.looseObject({ type: v.literal('entry_appended'), entry: Entry }),
  agent_changed: v.looseObject({ type: v.literal('agent_changed'), agent: JsonObject }),
  usage_changed: v.looseObject({ type: v.literal('usage_changed'), usage: UsageState }),
  task_failed: v.looseObject({
    type: v.literal('task_failed'),
    taskId: Id,
    kind: v.string(),
    message: v.string(),
  }),
  compaction_start: v.looseObject({
    type: v.literal('compaction_start'),
    taskId: Id,
    reason: CompactionReason,
    blocking: v.boolean(),
  }),
  compaction_end: v.looseObject({
    type: v.literal('compaction_end'),
    taskId: Id,
    reason: CompactionReason,
    error: v.optional(v.string()),
  }),
} satisfies Record<AgentEvent['type'], v.GenericSchema>

const sendEventSchemas = {
  ...agentEventSchemas,
  accepted: v.looseObject({ type: v.literal('accepted'), requestId: v.string(), submissionId: Id }),
} satisfies Record<AgentSendEvent['type'], v.GenericSchema>

const HistoryPageSchema = v.looseObject({
  entries: v.array(Entry),
  earlier: v.optional(v.literal(true)),
})

const AgentEventSchema = v.variant('type', Object.values(agentEventSchemas))
const AgentSendEventSchema = v.variant('type', Object.values(sendEventSchemas))

/** Whether `value` is an event of the `subscribe()` stream; unknown or malformed events are not. */
export function isAgentEvent(value: unknown): value is AgentEvent {
  return v.is(AgentEventSchema, value)
}

/** Whether `value` is an event of a `subscribe()` or `send()` stream. */
export function isAgentSendEvent(value: unknown): value is AgentSendEvent {
  return v.is(AgentSendEventSchema, value)
}

/** One SSE frame for `event`, named after its type. */
export function encodeAgentEvent(event: AgentSendEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
}

/** Parses one frame's data as an agent event, or `undefined` when it is not valid JSON or not an event. */
export function decodeAgentEvent(data: string): AgentEvent | undefined {
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch {
    return undefined
  }
  return isAgentEvent(value) ? value : undefined
}

/** Parses the result of `earlierHistory()`, or `undefined` when it is not valid. */
export function decodeHistoryPage(data: string): HistoryPage | undefined {
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch {
    return undefined
  }
  return isHistoryPage(value) ? value : undefined
}

function isHistoryPage(value: unknown): value is HistoryPage {
  return v.is(HistoryPageSchema, value)
}

const WorkspaceMember = v.looseObject({
  agentId: v.string(),
  displayName: v.string(),
  status: v.string(),
  participation: v.optional(v.picklist(['proactive', 'normal', 'quiet', 'mentioned'])),
})
const WorkspaceSummaryFields = {
  workspaceId: v.string(),
  name: v.string(),
  status: v.picklist(['active', 'archived']),
  members: v.array(WorkspaceMember),
  revision: v.number(),
  lastMessageSeq: v.number(),
  unreadCount: v.number(),
  working: v.boolean(),
  createdAt: v.number(),
  updatedAt: v.number(),
}
const WorkspaceSummary = v.looseObject(WorkspaceSummaryFields)
const WorkspaceView = v.looseObject({
  ...WorkspaceSummaryFields,
  instructions: v.string(),
})
const WorkspaceActor = v.variant('kind', [
  v.looseObject({ kind: v.literal('operator') }),
  v.looseObject({ kind: v.literal('system') }),
  v.looseObject({
    kind: v.literal('agent'),
    agentId: v.string(),
    displayName: v.string(),
  }),
])
const WorkspaceMessage = v.looseObject({
  seq: v.number(),
  messageId: v.string(),
  requestId: v.string(),
  actor: WorkspaceActor,
  content: v.string(),
  mentions: v.array(v.string()),
  everyone: v.optional(v.boolean()),
  createdAt: v.number(),
})
const WorkspaceTurn = v.looseObject({
  turnId: v.string(),
  messageId: v.string(),
  agentId: v.string(),
  state: v.picklist(['pending', 'running', 'completed', 'failed', 'cancelled']),
  attempt: v.number(),
  partialText: v.optional(v.string()),
  optional: v.optional(v.boolean()),
  declined: v.optional(v.boolean()),
  createdAt: v.number(),
})

const WorkspaceStreamEventSchema = v.variant('type', [
  v.looseObject({ type: v.literal('list'), workspaces: v.array(WorkspaceSummary) }),
  v.looseObject({
    type: v.literal('snapshot'),
    workspaceId: v.string(),
    workspace: WorkspaceView,
    messages: v.array(WorkspaceMessage),
    turns: v.array(WorkspaceTurn),
    routingMessageIds: v.optional(v.array(v.string())),
    readPosition: v.number(),
  }),
  v.looseObject({
    type: v.literal('summary'),
    workspaceId: v.string(),
    workspace: v.looseObject({ ...WorkspaceSummaryFields, instructions: v.optional(v.string()) }),
  }),
  v.looseObject({ type: v.literal('message'), workspaceId: v.string(), message: WorkspaceMessage }),
  v.looseObject({
    type: v.literal('files'),
    workspaceId: v.string(),
    revision: v.number(),
    sourceWorkIds: v.optional(v.array(v.string())),
  }),
  v.looseObject({ type: v.literal('turn'), workspaceId: v.string(), turn: WorkspaceTurn }),
  v.looseObject({
    type: v.literal('turn_delta'),
    workspaceId: v.string(),
    turnId: v.string(),
    delta: v.string(),
  }),
  v.looseObject({
    type: v.literal('turn_reset'),
    workspaceId: v.string(),
    turnId: v.string(),
  }),
  v.looseObject({
    type: v.literal('route'),
    workspaceId: v.string(),
    messageId: v.string(),
    active: v.boolean(),
  }),
  v.looseObject({ type: v.literal('read'), workspaceId: v.string(), readPosition: v.number() }),
  v.looseObject({
    type: v.literal('work'),
    workspaceId: v.string(),
    workId: v.string(),
    revision: v.number(),
  }),
  v.looseObject({
    type: v.literal('schedule'),
    workspaceId: v.string(),
    scheduleId: v.string(),
  }),
])

export function isWorkspaceStreamEvent(value: unknown): value is WorkspaceStreamEvent {
  return v.is(WorkspaceStreamEventSchema, value)
}

export function encodeWorkspaceEvent(event: WorkspaceStreamEvent): string {
  return `event: workspace\ndata: ${JSON.stringify(event)}\n\n`
}

export function decodeWorkspaceEvent(data: string): WorkspaceStreamEvent | undefined {
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch {
    return undefined
  }
  return isWorkspaceStreamEvent(value) ? value : undefined
}
