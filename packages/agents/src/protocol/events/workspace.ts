import * as v from 'valibot'
import type { WorkspaceStreamEvent } from '../workspaces.ts'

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
