import { claimRememberTurn, rememberClaimEntry } from '../../agent/local-db/memory.repository.ts'
import type { JobStatus } from '../jobs.ts'
import { MEMORY_AGENT_NAME, parseMemoryJob } from '../jobs.ts'
import type { WorkingMemoryDeps } from './deps.ts'

export const REMEMBER_LIMIT_PER_TURN = 3

export async function requestRemember(
  deps: WorkingMemoryDeps,
  taskId: string,
  content: string,
  resolveAnchor: () => Promise<number>,
  consumeApproval?: () => void,
): Promise<JobStatus> {
  const local = await deps.local()
  const entry = rememberClaimEntry(local, taskId) ?? (await resolveAnchor())
  const enqueue = async () => {
    deps.checkToolCall?.()
    const job = parseMemoryJob({
      kind: 'remember',
      sourceAgentId: deps.agentId(),
      content: content.trim(),
      sourceEntries: { from: entry, to: entry },
    })
    const anchor = claimRememberTurn(local, taskId, entry, REMEMBER_LIMIT_PER_TURN)
    if (anchor === undefined) {
      throw new Error(`Not saved: at most ${REMEMBER_LIMIT_PER_TURN} memories per turn`)
    }
    const memory = deps.env.AGENTS.getByName(MEMORY_AGENT_NAME)
    consumeApproval?.()
    return memory.enqueue({
      ...job,
      sourceEntries: { from: anchor, to: anchor },
    })
  }
  return deps.serialize ? deps.serialize(enqueue) : enqueue()
}
