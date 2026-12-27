import { parseEnum, parseJsonValue, parseNullableEnum } from '../../lib/reylo.ts'
import type { RunningJob } from '../../memory/extraction/context.ts'
import { JOB_PRIORITY, jobId, parseMemoryJob } from '../../memory/jobs.ts'
import type { JobOutcome, JobStatus, MemoryJob } from '../../memory/jobs.ts'
import type { LocalDb } from './local.ts'
import { queries } from './queries/index.ts'

const JOB_STATUSES = ['queued', 'running', 'settled'] as const
const JOB_OUTCOMES = ['persisted', 'declined', 'conflict', 'failed'] as const

export interface JobRow {
  jobId: string
  kind: string
  priority: number
  payloadJson: string
  status: (typeof JOB_STATUSES)[number]
  outcome: JobOutcome | null
  attempts: number
  notBefore: number
  startedAt: number | null
  createdAt: number
  settledAt: number | null
}

function parseJobRow(row: {
  jobId: string
  kind: string
  priority: number
  payloadJson: string
  status: string
  outcome: string | null
  attempts: number
  notBefore: number
  startedAt: number | null
  createdAt: number
  settledAt: number | null
}): JobRow {
  return {
    ...row,
    status: parseEnum(JOB_STATUSES, row.status, 'memory job status'),
    outcome: parseNullableEnum(JOB_OUTCOMES, row.outcome, 'memory job outcome'),
  }
}

function toStatus(row: JobRow, job = parseMemoryJob(parseJsonValue(row.payloadJson))): JobStatus {
  return {
    jobId: row.jobId,
    kind: job.kind,
    status: row.status,
    ...(row.outcome === null ? {} : { outcome: row.outcome }),
    attempts: row.attempts,
  }
}

const FORGET_BATCH = 500

export function jobRow(local: LocalDb, id: string): JobRow | undefined {
  const row = queries.getMemoryJobById.runSync(local.sql, { jobId: id })
  return row === null ? undefined : parseJobRow(row)
}

export async function storeJob(
  local: LocalDb,
  job: MemoryJob,
  checkpoint: number | undefined,
): Promise<JobStatus> {
  const id = await jobId(job)
  const now = Date.now()
  queries.insertMemoryJob.runSync(local.sql, {
    jobId: id,
    kind: job.kind,
    priority: JOB_PRIORITY[job.kind],
    payloadJson: JSON.stringify(job),
    notBefore: now,
    createdAt: now,
  })
  if (job.kind === 'extract' && checkpoint !== undefined && checkpoint <= job.afterEntry) {
    queries.updateReopenMemoryJob.runSync(local.sql, {
      jobId: id,
      notBefore: Date.now(),
    })
  }
  const row = jobRow(local, id)
  if (row === undefined) throw new Error('Job was not stored')
  return toStatus(row)
}

export function jobStatus(
  local: LocalDb,
  id: string,
  rememberOwner?: string,
): JobStatus | undefined {
  const row = jobRow(local, id)
  if (!row) return undefined
  const job = parseMemoryJob(parseJsonValue(row.payloadJson))
  if (
    rememberOwner !== undefined &&
    (job.kind !== 'remember' || job.sourceAgentId !== rememberOwner)
  )
    return undefined
  return toStatus(row, job)
}

export function runningJob(local: LocalDb): RunningJob | undefined {
  const row = queries.getRunningMemoryJob.runSync(local.sql)
  return row === null
    ? undefined
    : { jobId: row.jobId, job: parseMemoryJob(parseJsonValue(row.payloadJson)) }
}

export const STARVATION_LIMIT_MS = 60 * 60_000

export function nextJob(local: LocalDb, now: number): JobRow | undefined {
  const running = queries.getRunningMemoryJob.runSync(local.sql)
  if (running !== null) return parseJobRow(running)
  const starved = queries.getStarvedMemoryJob.runSync(local.sql, {
    before: now - STARVATION_LIMIT_MS,
  })
  if (starved !== null) return parseJobRow(starved)
  const due = queries.getDueMemoryJob.runSync(local.sql, { now })
  return due === null ? undefined : parseJobRow(due)
}

export function startJob(local: LocalDb, row: JobRow): { row: JobRow; job: MemoryJob } | undefined {
  if (row.status === 'queued') {
    queries.updateStartMemoryJob.runSync(local.sql, {
      jobId: row.jobId,
      attempts: row.attempts + 1,
      startedAt: Date.now(),
    })
  }
  const current = jobRow(local, row.jobId)
  return current === undefined
    ? undefined
    : { row: current, job: parseMemoryJob(parseJsonValue(current.payloadJson)) }
}

export function retryJob(local: LocalDb, id: string, at: number): void {
  queries.updateRetryMemoryJob.runSync(local.sql, { jobId: id, notBefore: at })
}

export function settleJob(local: LocalDb, id: string, outcome: JobOutcome): void {
  queries.updateSettleMemoryJob.runSync(local.sql, { jobId: id, outcome, settledAt: Date.now() })
}

export function nextDueAt(local: LocalDb): number | undefined {
  return queries.getNextMemoryJobDue.runSync(local.sql)?.notBefore
}

export function forgetSettledJobs(local: LocalDb, before: number): number {
  const old = queries.listSettledMemoryJobsBefore.runSync(local.sql, { before })
  if (old.length === 0) return 0
  const batch = old.slice(0, FORGET_BATCH).map((row) => row.jobId)
  queries.deleteMemoryJobsByIds.runSync(local.sql, { idsJson: JSON.stringify(batch) })
  return batch.length
}

export function declineJobsOf(local: LocalDb, agentId: string): number {
  return queries.updateDeclineMemoryJobsOfAgent.runSync(local.sql, {
    agentId,
    scope: `agent:${agentId}`,
    settledAt: Date.now(),
  }).length
}

export function askedToRemember(
  local: LocalDb,
  asked: { workspaceId: string; agentId: string; seq: number },
): boolean {
  return queries.findWorkspaceRememberJob.runSync(local.sql, asked) !== undefined
}
