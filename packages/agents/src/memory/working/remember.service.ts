/**
 * Accept a working agent's remember request after claiming its per-turn quota.
 *
 * @see docs/memory.md — Working agents
 *
 * @module
 */
import { claimRememberTurn, rememberClaimEntry } from '../../agent/local-db/memory.repository.ts'
import type { JobStatus } from '../jobs.ts'
import { MEMORY_AGENT_NAME, parseMemoryJob } from '../jobs.ts'
import type { WorkingMemoryDeps } from './deps.ts'

/** Remember requests a working agent may make in one turn. */
export const REMEMBER_LIMIT_PER_TURN = 3

/**
 * Reserve one slot for this Pi task and retry its original enqueue even if later inputs were adopted.
 * A replay can recover the committed anchor without consulting live execution provenance.
 */
export async function requestRemember(
  deps: WorkingMemoryDeps,
  taskId: string,
  content: string,
  resolveAnchor: () => Promise<number>,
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
    return deps.env.AGENTS.getByName(MEMORY_AGENT_NAME).enqueue({
      ...job,
      sourceEntries: { from: anchor, to: anchor },
    })
  }
  return deps.serialize ? deps.serialize(enqueue) : enqueue()
}
