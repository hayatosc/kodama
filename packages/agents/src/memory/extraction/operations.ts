import { extractionProgress } from '../../agent/local-db/memory.repository.ts'
import { jobOperationContext, requireMemoryJob } from './context.ts'
import type { MemoryJobDeps, RunningJob } from './context.ts'
import type { MemoryJob } from '../jobs.ts'
import { memoryDb } from '../store/db.ts'
import { isWorkspaceExtract } from '../jobs.ts'
import { applyOperation } from '../store/records.service.ts'
import type { Operation } from '../store/records.service.ts'
import { writeShared } from '../shared.service.ts'
import type { SharedWrite } from '../shared.service.ts'

export async function extractionReadThrough(
  deps: MemoryJobDeps,
  running: RunningJob,
): Promise<number> {
  return (
    (await extractionProgress(deps.storage, running.jobId))?.through ??
    (running.job.kind === 'extract' ? running.job.afterEntry : 0)
  )
}

export async function executeSharedWrite(deps: MemoryJobDeps, callId: string, input: SharedWrite) {
  const running = await deps.runningJob()
  if (running?.job.kind !== 'consolidate' || running.job.scope.startsWith('workspace:')) {
    throw new Error('shared_write needs a consolidate job')
  }
  return writeShared(
    memoryDb(deps.env.MEMORY_DB),
    await jobOperationContext(running, callId, deps.now?.() ?? Date.now()),
    input,
    running.job.scope,
  )
}

export async function skillJobContext(deps: MemoryJobDeps, callId = '') {
  const running = await deps.runningJob()
  if (running?.job.kind !== 'consolidate' || !running.job.scope.startsWith('agent:')) {
    throw new Error('Skills change only in a consolidate job of an agent scope')
  }
  return {
    agentId: running.job.scope.slice('agent:'.length),
    context: await jobOperationContext(running, callId, deps.now?.() ?? Date.now()),
  }
}

export async function executeJobOperation(
  deps: MemoryJobDeps,
  callId: string,
  operation: (job: MemoryJob, now: number) => Operation,
) {
  const running = await requireMemoryJob(deps)
  const now = deps.now?.() ?? Date.now()
  const op = operation(running.job, now)
  const { job } = running
  if (job.kind === 'extract') {
    const through = await extractionReadThrough(deps, running)
    const end =
      op.type === 'checkpoint'
        ? op.lastEntryId
        : op.type === 'write' || op.type === 'supersede'
          ? op.record.sourceEntries?.to
          : op.type === 'invalidate'
            ? op.evidence.sourceEntries?.to
            : undefined
    if (end !== undefined && end > through) {
      throw new Error(`Entry ${end} exceeds the job's read range through ${through}`)
    }
  }
  if (job.kind === 'consolidate' && job.scope.startsWith('shared:') && op.type !== 'decline') {
    throw new Error('Shared records change only through shared_write, which checks their sources')
  }
  if (job.kind === 'consolidate' && op.type === 'write') {
    throw new Error(
      'Consolidation cannot add records. Keep equivalent records unchanged or use memory_supersede to revise one.',
    )
  }
  const context = await jobOperationContext(running, callId, now)
  if (isWorkspaceExtract(job)) {
    if (op.type !== 'checkpoint' && op.type !== 'decline') {
      throw new Error(
        'workspace_memory_curation_staged: workspace extraction records require the curation layer',
      )
    }
    return applyOperation(memoryDb(deps.env.MEMORY_DB), context, op)
  }
  if (job.kind === 'extract' || job.kind === 'remember')
    return deps.env.AGENTS.getByName(job.sourceAgentId).applyExtractionOperation(context, op, job)
  return applyOperation(memoryDb(deps.env.MEMORY_DB), context, op)
}
