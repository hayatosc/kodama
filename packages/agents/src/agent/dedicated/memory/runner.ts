import { managementDb } from '../../../control-plane/db.ts'
import { admitAgent, isRemovedAgent } from '../../../control-plane/registry.service.ts'
import { safeFailure } from '../../../lib/errors.ts'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { Harness, Submission, SubmissionDraft } from '@earendil-works/pi-durable'
import type { FailedJobAudit } from '../../../memory/store/job-results.repository.ts'
import { jobOutcome, recordJobFailure } from '../../../memory/store/job-results.repository.ts'
import type { AgentEnv } from '../../../env.ts'
import type { ConsolidationCursor } from '../../../memory/consolidation.service.ts'
import { consolidateDaily } from '../../../memory/consolidation.service.ts'
import {
  extractSourceId,
  isWorkspaceExtract,
  parseMemoryJob,
  MEMORY_AGENT_ID,
} from '../../../memory/jobs.ts'
import { waitForAllTasks } from '../../runtime/harness.ts'
import { USAGE_CONTEXT_KEY } from '../../runtime/usage.ts'
import type { UsageAttribution } from '../../local-db/usage.repository.ts'
import type { JobOutcome, JobStatus, MemoryJob } from '../../../memory/jobs.ts'
import { needsPrune } from '../../../memory/prune/runs.ts'
import { visitRequiredOverrides } from '../../../memory/store/maintenance.service.ts'
import { memoryDb } from '../../../memory/store/db.ts'
import { recordScopesByRun } from '../../../memory/store/records.repository.ts'
import { workspaceObjectName } from '../../../lib/workspace-object-name.ts'
import type { WorkspaceExtractionContext } from '../../workspace/types.ts'
import { sourceExtractionCheckpoint } from '../../../memory/store/checkpoint.repository.ts'
import type { MemoryDb, Scope } from '../../../memory/store/db.ts'
import type { LocalDb } from '../../local-db/local.ts'
import { setAlarm, setAlarmNoLaterThan } from '../../runtime/alarms.ts'
import { jobPrompt } from './config.ts'
import {
  forgetSettledJobs,
  nextDueAt,
  nextJob,
  retryJob,
  runningJob,
  settleJob,
  startJob,
  storeJob,
} from '../../local-db/memory-jobs.repository.ts'
import type { JobRow } from '../../local-db/memory-jobs.repository.ts'

const context = BACKGROUND_CONTEXT

export const HEARTBEAT_MS = 60_000
export const JOB_RETRY_DELAYS_MS: readonly number[] = [60_000, 10 * 60_000, 60 * 60_000]
export const JOB_TIME_LIMIT_MS = 15 * 60_000
const CONSOLIDATE_CURSOR_KEY = 'kodama:consolidate-cursor'
const REQUIRED_OVERRIDE_CURSOR_KEY = 'kodama:required-override-cursor'
const FAILED_JOB_AUDIT_KEY = 'kodama:failed-job-audit'

export interface MemoryAgentContext {
  env: AgentEnv
  storage: DurableObjectStorage
  harness: () => Promise<Harness>
  local: () => Promise<LocalDb>
  admit: (draft: SubmissionDraft) => Promise<Submission>
  prune: () => Promise<unknown>
}

export async function enqueueJob(ctx: MemoryAgentContext, value: unknown): Promise<JobStatus> {
  const job = parseMemoryJob(value)
  const checkpoint =
    job.kind === 'extract'
      ? await sourceExtractionCheckpoint(
          memoryDb(ctx.env.MEMORY_DB),
          isWorkspaceExtract(job) ? 'workspace' : 'agent',
          extractSourceId(job),
        )
      : undefined
  const status = await storeJob(await ctx.local(), job, checkpoint)
  await setAlarmNoLaterThan(ctx.storage, 'jobs', Date.now() + HEARTBEAT_MS)
  return status
}

export function consolidate(
  ctx: MemoryAgentContext,
  now: number,
  enqueue: (job: MemoryJob) => Promise<unknown>,
): Promise<{ scopes: number }> {
  const db = memoryDb(ctx.env.MEMORY_DB)
  return consolidateDaily({
    db,
    cleanupRequiredOverrides: async (runId, at) => {
      const after = (await ctx.storage.get<string>(REQUIRED_OVERRIDE_CURSOR_KEY)) ?? ''
      const next = await visitRequiredOverrides(db, after, async (row) => {
        const owner = row.scope.slice('agent:'.length)
        try {
          const name = await admitAgent(managementDb(ctx.env.MANAGEMENT_DB), owner, 'read')
          await ctx.env.AGENTS.getByName(name).cleanupRequiredOverride(row, runId, at)
        } catch (error) {
          console.warn('Required override cleanup deferred', row.id, safeFailure(error))
        }
      })
      await ctx.storage.put(REQUIRED_OVERRIDE_CURSOR_KEY, next)
    },
    forgetSettledJobs: async (before) => forgetSettledJobs(await ctx.local(), before),
    enqueue,
    readCursor: () => ctx.storage.get<ConsolidationCursor | Scope>(CONSOLIDATE_CURSOR_KEY),
    writeCursor: (cursor) => ctx.storage.put(CONSOLIDATE_CURSOR_KEY, cursor),
    now,
  })
}

export async function drainJobs(ctx: MemoryAgentContext): Promise<void> {
  await ctx.harness()
  for (;;) {
    const local = await ctx.local()
    const row = nextJob(local, Date.now())
    if (row === undefined) break
    await setAlarm(ctx.storage, 'jobs', Date.now() + HEARTBEAT_MS)
    const audit = local.kv.get<FailedJobAudit>(FAILED_JOB_AUDIT_KEY)
    if (audit !== undefined) {
      await recordJobFailure(memoryDb(ctx.env.MEMORY_DB), audit)
      local.transactionSync(() => {
        settleJob(local, audit.jobId, 'failed')
        local.kv.delete(FAILED_JOB_AUDIT_KEY)
      })
    } else {
      await runJob(ctx, row)
    }
    await pruneIfNeeded(ctx)
  }
  await pruneIfNeeded(ctx)
  await setAlarm(ctx.storage, 'jobs', nextDueAt(await ctx.local()))
}

export async function stopOverdueJob(ctx: MemoryAgentContext, now: number): Promise<boolean> {
  const row = nextJob(await ctx.local(), now)
  if (row?.status !== 'running' || row.startedAt === null) return false
  if (row.startedAt + JOB_TIME_LIMIT_MS > now) return false
  const harness = await ctx.harness()
  await (await harness.root(context)).abort(context)
  return true
}

export async function stopJobAbout(ctx: MemoryAgentContext, agentId: string): Promise<boolean> {
  const running = runningJob(await ctx.local())
  if (running === undefined || jobAgentId(running.job) !== agentId) return false
  const harness = await ctx.harness()
  await (await harness.root(context)).abort(context)
  return true
}

async function pruneIfNeeded(ctx: MemoryAgentContext): Promise<void> {
  if (await needsPrune(ctx.storage, await ctx.local())) await ctx.prune()
}

function jobAgentId(job: MemoryJob): string | undefined {
  if (isWorkspaceExtract(job)) return undefined
  if ('sourceAgentId' in job) return job.sourceAgentId
  return job.scope.startsWith('agent:') ? job.scope.slice('agent:'.length) : undefined
}

async function runJob(ctx: MemoryAgentContext, queued: JobRow): Promise<void> {
  const local = await ctx.local()
  const started = startJob(local, queued)
  if (started === undefined) return
  const { row, job } = started
  const agentId = jobAgentId(job)
  if (
    agentId !== undefined &&
    (await isRemovedAgent(managementDb(ctx.env.MANAGEMENT_DB), agentId))
  ) {
    const harness = await ctx.harness()
    await (await harness.root(context)).abort(context)
    await waitForAllTasks(harness)
    settleJob(local, row.jobId, 'declined')
    return
  }
  ctx.storage.kv.put(USAGE_CONTEXT_KEY, {
    jobId: row.jobId,
    chargedAgentId:
      !isWorkspaceExtract(job) && 'sourceAgentId' in job ? job.sourceAgentId : MEMORY_AGENT_ID,
    actorKind: 'system',
  } satisfies UsageAttribution)
  let outcome: JobOutcome | 'retry'
  try {
    const workspace = isWorkspaceExtract(job)
      ? await ctx.env.AGENTS.getByName(
          workspaceObjectName(job.sourceWorkspaceId),
        ).workspaceExtractionContext()
      : undefined
    outcome =
      queued.status === 'queued' && (await skipsWorkspaceExtract(ctx, job, workspace))
        ? await jobOutcome(memoryDb(ctx.env.MEMORY_DB), row.jobId)
        : await runModelJob(
            { harness: await ctx.harness(), admit: ctx.admit, db: memoryDb(ctx.env.MEMORY_DB) },
            row,
            job,
            workspace,
          )
    if (outcome !== 'retry') await notifySource(ctx, job, row.jobId)
  } catch (error) {
    console.error('Memory job failed', row.jobId, safeFailure(error))
    outcome = 'retry'
  }
  await waitForAllTasks(await ctx.harness())
  ctx.storage.kv.delete(USAGE_CONTEXT_KEY)
  if (outcome !== 'retry') {
    if (job.kind === 'extract' && job.throughEntry !== undefined) {
      const checkpoint = await sourceExtractionCheckpointForContinuation(ctx, job)
      if (checkpoint > job.afterEntry && checkpoint < job.throughEntry) {
        const continuation = isWorkspaceExtract(job)
          ? {
              kind: 'extract' as const,
              sourceKind: 'workspace' as const,
              sourceWorkspaceId: job.sourceWorkspaceId,
              afterEntry: checkpoint,
              throughEntry: job.throughEntry,
            }
          : {
              kind: 'extract' as const,
              sourceAgentId: job.sourceAgentId,
              afterEntry: checkpoint,
              throughEntry: job.throughEntry,
            }
        await enqueueJob(ctx, continuation)
      }
    }
    return settleJob(local, row.jobId, outcome)
  }
  const delay = JOB_RETRY_DELAYS_MS[row.attempts - 1]
  if (delay !== undefined) return retryJob(local, row.jobId, Date.now() + delay)
  local.kv.put(FAILED_JOB_AUDIT_KEY, {
    id: crypto.randomUUID(),
    at: Date.now(),
    jobId: row.jobId,
    kind: row.kind,
    attempts: row.attempts,
  } satisfies FailedJobAudit)
}

// An archived room, or one where no member allows extraction, keeps its checkpoint, so its entries
// are read once that changes. A job that
// starts behind the checkpoint overlaps an earlier job; only its remaining range is continued.
async function skipsWorkspaceExtract(
  ctx: MemoryAgentContext,
  job: MemoryJob,
  workspace: WorkspaceExtractionContext | undefined,
): Promise<boolean> {
  if (!isWorkspaceExtract(job) || workspace === undefined) return false
  if (workspace.status !== 'active' || !workspace.extracts) return true
  return (await sourceExtractionCheckpointForContinuation(ctx, job)) > job.afterEntry
}

async function sourceExtractionCheckpointForContinuation(
  ctx: MemoryAgentContext,
  job: Extract<MemoryJob, { kind: 'extract' }>,
): Promise<number> {
  return sourceExtractionCheckpoint(
    memoryDb(ctx.env.MEMORY_DB),
    isWorkspaceExtract(job) ? 'workspace' : 'agent',
    extractSourceId(job),
  )
}

async function notifySource(ctx: MemoryAgentContext, job: MemoryJob, jobId: string): Promise<void> {
  if (isWorkspaceExtract(job)) {
    try {
      const scopes = await recordScopesByRun(memoryDb(ctx.env.MEMORY_DB), jobId)
      if (scopes.length === 0) return
      await ctx.env.AGENTS.getByName(
        workspaceObjectName(job.sourceWorkspaceId),
      ).workspaceMemoryChangedFor(scopes)
    } catch (error) {
      console.error('Memory change notice failed', job.sourceWorkspaceId, safeFailure(error))
    }
    return
  }
  if (!('sourceAgentId' in job)) return
  try {
    if (await isRemovedAgent(managementDb(ctx.env.MANAGEMENT_DB), job.sourceAgentId)) return
    await ctx.env.AGENTS.getByName(job.sourceAgentId).memoryChanged()
  } catch (error) {
    console.error('Memory change notice failed', job.sourceAgentId, safeFailure(error))
  }
}

interface ModelJobDeps {
  harness: Harness
  admit: (draft: SubmissionDraft) => Promise<Submission>
  db: MemoryDb
}

async function runModelJob(
  deps: ModelJobDeps,
  row: JobRow,
  job: MemoryJob,
  workspace?: WorkspaceExtractionContext,
): Promise<JobOutcome | 'retry'> {
  const { harness } = deps
  const requestId = `${row.jobId}-${row.attempts}`
  const root = await harness.root(context)
  const existing = await harness.commit(
    (tx) => tx.submissionByRequest(ROOT_CONVERSATION_ID, requestId),
    context,
  )
  let submission: Submission | undefined =
    existing === undefined ? undefined : await harness.submission(existing.id, context)
  if (submission === undefined) {
    await waitForAllTasks(harness)
    await root.reset(undefined, context)
    submission = await deps.admit({
      type: 'input',
      requestId,
      content: jobPrompt(job, workspace),
      whenBusy: 'followUp',
    })
  }
  const settled = await submission.wait(context)
  if (settled.status !== 'done') return 'retry'
  return jobOutcome(deps.db, row.jobId)
}
