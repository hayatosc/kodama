import { parseEnum } from '../../../shared/reylo.ts'
import type { JobOutcome } from '../jobs.ts'
import type { MemoryDb } from './db.ts'
import { queries } from './queries/index.ts'

export async function listMemoryReports(db: MemoryDb) {
  const rows = await queries.listMemoryReports.run(db)
  return rows.flatMap(({ day, ...counts }) => (day ? [{ day, ...counts }] : [])).reverse()
}

export async function jobOutcome(db: MemoryDb, jobId: string): Promise<JobOutcome> {
  const row = await queries.getJobOutcome.run(db, { jobId })
  return parseEnum(['persisted', 'declined', 'conflict'], row.outcome, 'memory job outcome')
}

export interface FailedJobAudit {
  id: string
  at: number
  jobId: string
  kind: string
  attempts: number
}

export async function recordJobFailure(db: MemoryDb, audit: FailedJobAudit): Promise<void> {
  await queries.insertJobFailure.run(db, {
    at: audit.at,
    jobId: audit.jobId,
    opId: audit.id,
    detailJson: JSON.stringify({ kind: audit.kind, attempts: audit.attempts }),
  })
}
