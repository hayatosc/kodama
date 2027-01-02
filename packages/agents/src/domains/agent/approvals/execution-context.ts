import { AsyncLocalStorage } from 'node:async_hooks'
import type { CreateAgentOverrides } from '../../../protocol.ts'
import type { AgentSettings } from '../../../protocol.ts'
import type { SubmissionId } from '@earendil-works/pi-durable'
import { toolRefusal } from '../runtime/guard.ts'
import { needsApproval } from './risk.ts'

const execution = new AsyncLocalStorage<{
  trace: { taskId: number; submissionIds: readonly SubmissionId[] }
  name: string
  approved: boolean
  automaticMcpWrite: boolean
  signal?: AbortSignal
  overrides?: CreateAgentOverrides
}>()

/** Pi owns these IDs; provider-supplied call IDs can contain arbitrary text. */
export function currentToolTrace() {
  return execution.getStore()?.trace
}

export function approvedAgentOverrides(): CreateAgentOverrides | undefined {
  return execution.getStore()?.overrides
}

export function assertExecutionPermission(
  settings: AgentSettings | undefined,
  toolName?: string,
): void {
  const call = execution.getStore()
  call?.signal?.throwIfAborted()
  const name = toolName ?? call?.name
  if (!name) return
  const reason = toolRefusal(settings, name, 'working')
  if (reason) throw new Error(reason)
  if (
    needsApproval(settings, name, call?.name === name && call.automaticMcpWrite) &&
    !(call?.name === name && call.approved)
  )
    throw new Error('approval_required')
}

export function runWithExecution<T>(
  store: {
    trace: { taskId: number; submissionIds: readonly SubmissionId[] }
    name: string
    approved: boolean
    automaticMcpWrite: boolean
    signal?: AbortSignal
    overrides?: CreateAgentOverrides
  },
  run: () => T,
): T {
  return execution.run(store, run)
}
