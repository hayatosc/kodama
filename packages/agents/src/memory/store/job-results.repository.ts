/**
 * Data-access repository for memory job outcomes and terminal failure audit rows.
 *
 * @module
 */
import { parseEnum } from '../../lib/reylo.ts'
import type { JobOutcome } from '../jobs.ts'
import type { MemoryDb } from './db.ts'
import { queries } from './queries/index.ts'

/** Outcome of a completed submission, including conflicts that wrote no operation. */
export async function jobOutcome(db: MemoryDb, jobId: string): Promise<JobOutcome> {
  const row = await queries.getJobOutcome.run(db, { jobId })
  return parseEnum(['persisted', 'declined', 'conflict'], row.outcome, 'memory job outcome')
}

/** Durable audit intent for one terminal failure. */
export interface FailedJobAudit {
  id: string
  at: number
  jobId: string
  kind: string
  attempts: number
}

/** Append this audit intent at most once, including after an ambiguous D1 response. */
export async function recordJobFailure(db: MemoryDb, audit: FailedJobAudit): Promise<void> {
  await queries.insertJobFailure.run(db, {
    at: audit.at,
    jobId: audit.jobId,
    opId: audit.id,
    detailJson: JSON.stringify({ kind: audit.kind, attempts: audit.attempts }),
  })
}
