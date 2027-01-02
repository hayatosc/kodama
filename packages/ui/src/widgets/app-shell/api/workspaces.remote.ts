import { command, query } from '$app/server'
import * as v from 'valibot'
import { MessageContent } from '#shared/config/message-limit.js'
import { workspace } from './core.remote.js'
import {
  AgentId,
  attempt,
  RequestId,
  WorkspaceId,
  WorkspaceInstructions,
  WorkspaceMemberIds,
  WorkspaceName,
  WorkspaceParticipation,
  service,
} from './remote-common.js'

export const createWorkspace = command(
  v.object({
    requestId: RequestId,
    name: WorkspaceName,
    instructions: v.optional(WorkspaceInstructions),
    memberIds: WorkspaceMemberIds,
  }),
  async (input) =>
    attempt(async () => {
      const created = await service().createWorkspace(input)
      void workspace().refresh()
      return created
    }),
)

export const updateWorkspace = command(
  v.object({
    workspaceId: WorkspaceId,
    requestId: RequestId,
    name: v.optional(WorkspaceName),
    instructions: v.optional(WorkspaceInstructions),
  }),
  async ({ workspaceId, ...change }) =>
    attempt(async () => {
      const updated = await service().updateWorkspace(workspaceId, change)
      void workspace().refresh()
      return updated
    }),
)

export const changeWorkspaceMembers = command(
  v.object({
    workspaceId: WorkspaceId,
    requestId: RequestId,
    memberIds: WorkspaceMemberIds,
    expectedMemberIds: v.optional(WorkspaceMemberIds),
  }),
  async ({ workspaceId, ...change }) =>
    attempt(async () => {
      const updated = await service().changeWorkspaceMembers(workspaceId, change)
      void workspace().refresh()
      return updated
    }),
)

export const archiveWorkspace = command(
  v.object({ workspaceId: WorkspaceId, requestId: RequestId }),
  async ({ workspaceId, requestId }) =>
    attempt(async () => {
      const archived = await service().archiveWorkspace(workspaceId, { requestId })
      void workspace().refresh()
      return archived
    }),
)

export const restoreWorkspace = command(
  v.object({ workspaceId: WorkspaceId, requestId: RequestId }),
  async ({ workspaceId, requestId }) =>
    attempt(async () => {
      const restored = await service().restoreWorkspace(workspaceId, { requestId })
      void workspace().refresh()
      return restored
    }),
)

export const sendWorkspaceMessage = command(
  v.object({
    workspaceId: WorkspaceId,
    requestId: RequestId,
    content: MessageContent,
    mentions: v.optional(v.array(AgentId)),
    everyone: v.optional(v.boolean()),
    replyToMessageId: v.optional(v.string()),
  }),
  async ({ workspaceId, ...request }) =>
    attempt(() => service().sendWorkspaceMessage(workspaceId, request)),
)

export const stopWorkspace = command(
  v.object({ workspaceId: WorkspaceId, turnId: v.optional(v.string()) }),
  async ({ workspaceId, turnId }) =>
    attempt(() => service().stopWorkspace(workspaceId, turnId === undefined ? {} : { turnId })),
)

export const retryWorkspaceTurn = command(
  v.object({
    workspaceId: WorkspaceId,
    requestId: RequestId,
    turnId: v.pipe(v.string(), v.minLength(1)),
  }),
  async ({ workspaceId, requestId, turnId }) =>
    attempt(() => service().retryWorkspaceTurn(workspaceId, { requestId, turnId })),
)

export const workspaceMemories = query(
  v.object({
    workspaceId: WorkspaceId,
    before: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  }),
  async ({ workspaceId, before }) =>
    attempt(() =>
      service().workspaceMemories(workspaceId, before === undefined ? undefined : { before }),
    ),
)

export const openWorkspaceMemorySource = command(
  v.object({
    workspaceId: WorkspaceId,
    memoryId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  }),
  async ({ workspaceId, memoryId }) =>
    attempt(() => service().openWorkspaceMemorySource(workspaceId, { memoryId })),
)

export const loadWorkspaceMemories = command(
  v.object({
    workspaceId: WorkspaceId,
    before: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100))),
  }),
  async ({ workspaceId, before, limit }) =>
    attempt(() =>
      service().workspaceMemories(workspaceId, {
        ...(before === undefined ? {} : { before }),
        ...(limit === undefined ? {} : { limit }),
      }),
    ),
)

export const mutateWorkspaceMemory = command(
  v.object({
    workspaceId: WorkspaceId,
    requestId: RequestId,
    action: v.picklist(['correct', 'delete', 'move']),
    memoryId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
    revision: v.pipe(v.number(), v.integer(), v.minValue(1)),
    content: v.optional(MessageContent),
    kind: v.optional(v.picklist(['fact', 'instruction', 'event', 'task'])),
    importance: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
    scope: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  }),
  async ({ workspaceId, ...request }) =>
    attempt(() => service().mutateWorkspaceMemory(workspaceId, request)),
)

export const markWorkspaceRead = command(
  v.object({
    workspaceId: WorkspaceId,
    lastReadSeq: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
  }),
  async ({ workspaceId, lastReadSeq }) =>
    attempt(() => service().markWorkspaceRead(workspaceId, { lastReadSeq })),
)

export const workspaceHistory = query(
  v.object({
    workspaceId: WorkspaceId,
    before: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
    limit: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.maxValue(100))),
  }),
  async ({ workspaceId, before, limit }) =>
    service().workspaceTimeline(workspaceId, {
      ...(before === undefined ? {} : { before }),
      limit: limit ?? 50,
    }),
)

export const setWorkspaceMemberParticipation = command(
  v.object({
    workspaceId: WorkspaceId,
    requestId: RequestId,
    agentId: AgentId,
    participation: WorkspaceParticipation,
  }),
  async ({ workspaceId, ...request }) =>
    attempt(() => service().setWorkspaceMemberParticipation(workspaceId, request)),
)
