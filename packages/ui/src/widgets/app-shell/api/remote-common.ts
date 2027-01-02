import {
  AgentIdSchema,
  RequestIdSchema,
  WorkspaceIdSchema,
  WorkspaceInstructionsSchema,
  WorkspaceMemberIdsSchema,
  WorkspaceNameSchema,
  WorkspaceParticipationSchema,
} from '@kodama/agents/protocol'
import { error } from '@sveltejs/kit'
import * as v from 'valibot'
import { isServiceRefusal } from '#shared/api/failure.js'
import { agentService } from '#shared/server/agent-service.server.js'
import type { AgentServiceRpc } from '#shared/api/agent-service.js'

export const service = (): AgentServiceRpc => agentService()

function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure)
}

export async function attempt<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (failure) {
    error(isServiceRefusal(failure) ? 400 : 502, messageOf(failure))
  }
}

export const AgentId = AgentIdSchema
export const WorkspaceId = WorkspaceIdSchema
export const RequestId = RequestIdSchema
export const WorkspaceName = v.pipe(v.string(), v.trim(), WorkspaceNameSchema)
export const WorkspaceInstructions = WorkspaceInstructionsSchema
export const WorkspaceParticipation = WorkspaceParticipationSchema
export const WorkspaceMemberIds = WorkspaceMemberIdsSchema
