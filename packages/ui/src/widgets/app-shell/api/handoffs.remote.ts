import { command, query } from '$app/server'
import * as v from 'valibot'
import {
  AgentId,
  attempt,
  RequestId,
  WorkspaceId,
  WorkspaceInstructions,
  WorkspaceMemberIds,
  WorkspaceName,
  service,
} from './remote-common.js'

export const handoffsForRequests = query(
  v.object({
    agentId: AgentId,
    requestIds: v.pipe(v.array(RequestId), v.minLength(1), v.maxLength(20)),
    revision: v.number(),
  }),
  async ({ agentId, requestIds }) =>
    attempt(async () => {
      return service().workspaceHandoffReceiptsForRequests(agentId, [...new Set(requestIds)])
    }),
)

export const handoffDestination = query(WorkspaceId, async (workspaceId) =>
  attempt(() => service().handoffDestination(workspaceId)),
)

const HandoffKey = v.pipe(v.string(), v.minLength(1), v.maxLength(500))
const HandoffRevision = v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1)))

export const updateHandoff = command(
  v.object({
    handoffKey: HandoffKey,
    expectedRevision: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
    newWorkspace: v.object({
      name: WorkspaceName,
      instructions: v.optional(WorkspaceInstructions),
      memberIds: v.optional(WorkspaceMemberIds),
    }),
  }),
  async ({ handoffKey, ...request }) => attempt(() => service().updateHandoff(handoffKey, request)),
)

export const confirmHandoff = command(
  v.object({
    handoffKey: HandoffKey,
    expectedRevision: HandoffRevision,
    selectedWorkspaceId: v.optional(WorkspaceId),
  }),
  async ({ handoffKey, ...request }) =>
    attempt(() => service().confirmHandoff(handoffKey, request)),
)

export const dismissHandoff = command(
  v.object({ handoffKey: HandoffKey, expectedRevision: HandoffRevision }),
  async ({ handoffKey, ...request }) =>
    attempt(() => service().dismissHandoff(handoffKey, request)),
)

export const retryHandoff = command(
  v.object({ handoffKey: HandoffKey, expectedRevision: HandoffRevision }),
  async ({ handoffKey, ...request }) => attempt(() => service().retryHandoff(handoffKey, request)),
)
