import {
  AgentIdSchema,
  CredentialIdSchema,
  RequestIdSchema,
  VersionSchema,
} from '@kodama/agents/protocol'
import { error } from '@sveltejs/kit'
import { isServiceRefusal } from '#shared/api/failure.js'

export const AgentId = AgentIdSchema
export const CredentialId = CredentialIdSchema
export const Version = VersionSchema
export const RequestId = RequestIdSchema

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
