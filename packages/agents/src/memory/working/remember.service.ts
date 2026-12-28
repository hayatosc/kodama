import { claimRememberTurn, rememberClaimEntry } from '../../agent/local-db/memory.repository.ts'
import type { JobStatus } from '../jobs.ts'
import { MEMORY_AGENT_NAME, parseMemoryJob } from '../jobs.ts'
import type { WorkingMemoryDeps } from './deps.ts'

export const REMEMBER_LIMIT_PER_TURN = 3
export const WORKSPACE_FACTS_PER_TURN = 5
export const REMEMBER_LIMIT_REACHED = `Not saved: at most ${REMEMBER_LIMIT_PER_TURN} memories per turn`

export async function requestRemember(
  deps: WorkingMemoryDeps,
  taskId: string,
  content: string,
  resolveAnchor: () => Promise<{ entry: number; ownerAsked: boolean }>,
): Promise<JobStatus> {
  const local = await deps.local()
  const claimed = rememberClaimEntry(local, taskId)
  const { entry, ownerAsked } =
    claimed === undefined ? await resolveAnchor() : { entry: claimed, ownerAsked: false }
  const enqueue = async () => {
    deps.checkToolCall?.()
    const job = parseMemoryJob({
      kind: 'remember',
      sourceAgentId: deps.agentId(),
      ...(ownerAsked && { ownerAsked }),
      content: content.trim(),
      sourceEntries: { from: entry, to: entry },
    })
    const anchor = claimRememberTurn(local, taskId, entry, REMEMBER_LIMIT_PER_TURN)
    if (anchor === undefined) {
      throw new Error(REMEMBER_LIMIT_REACHED)
    }
    return deps.env.AGENTS.getByName(MEMORY_AGENT_NAME).enqueue({
      ...job,
      sourceEntries: { from: anchor, to: anchor },
    })
  }
  return deps.serialize ? deps.serialize(enqueue) : enqueue()
}

export async function rememberFromWorkspace(
  deps: WorkingMemoryDeps,
  source: { workspaceId: string; seq: number },
  facts: string[],
): Promise<JobStatus[]> {
  const enqueue = async () => {
    deps.checkToolCall?.()
    const jobs = facts.map((fact) =>
      parseMemoryJob({
        kind: 'remember',
        sourceAgentId: deps.agentId(),
        sourceWorkspaceId: source.workspaceId,
        content: fact.trim(),
        sourceEntries: { from: source.seq, to: source.seq },
      }),
    )
    const memoryAgent = deps.env.AGENTS.getByName(MEMORY_AGENT_NAME)
    return Promise.all(jobs.map((job) => memoryAgent.enqueue(job)))
  }
  return deps.serialize ? deps.serialize(enqueue) : enqueue()
}
