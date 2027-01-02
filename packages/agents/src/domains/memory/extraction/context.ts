import type { AgentEnv } from '../../../env.ts'
import { sha256Hex } from '../../../shared/hash.ts'
import type { RunningJob } from '../../../protocol/memory-jobs.ts'
import type { OperationContext } from '../store/statements.ts'

export type { RunningJob } from '../../../protocol/memory-jobs.ts'

export interface MemoryJobDeps {
  env: AgentEnv
  storage: DurableObjectStorage
  runningJob: () => Promise<RunningJob | undefined>
  now?: () => number
}

export async function requireMemoryJob(deps: MemoryJobDeps): Promise<RunningJob> {
  const running = await deps.runningJob()
  if (running === undefined) throw new Error('No memory job is running')
  return running
}

export async function jobOperationContext(
  running: RunningJob,
  callId: string,
  now: number,
): Promise<OperationContext> {
  return {
    opId: await sha256Hex(`${running.jobId}:${callId}`),
    jobId: running.jobId,
    runId: running.jobId,
    actor: 'memory-agent',
    now,
  }
}
