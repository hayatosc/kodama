import { prepareQuery } from '../lib/reylo.ts'
import type { ReviewFindingsRequest, ReviewRun, ReviewSummary } from '../protocol.ts'
import type { ManagementDb } from './db.ts'
import { queries } from './queries/index.ts'

// Give UTC timestamps the same fractional precision for SQLite's text comparisons.
function timeKey(utc: string): string {
  return `${utc.slice(0, 19)}.${utc.slice(20, -1).padEnd(9, '0')}Z`
}

function revisionKey(request: ReviewFindingsRequest) {
  const startedAt = timeKey(request.startedAt)
  const updatedAt = timeKey(request.updatedAt)
  if (updatedAt < startedAt) throw new TypeError('Review update precedes its start')
  return { repo: request.repo, prNumber: request.number, startedAt, updatedAt }
}

export async function upsertReviewRun(db: ManagementDb, run: ReviewRun): Promise<void> {
  const { result, metrics, ...metadata } = run
  const summary: ReviewSummary = {
    ...metadata,
    result: !('findings' in result)
      ? result
      : {
          total: result.findings.length,
          open: result.findings.filter((finding) => finding.state === 'open').length,
        },
  }
  const revision = revisionKey(run)
  // Copy only the accepted revision, without sending findings to D1 twice.
  await db.batch([
    prepareQuery(db, queries.upsertReviewRun, {
      ...revision,
      summaryJson: JSON.stringify(summary),
      findingsJson: 'findings' in result ? JSON.stringify(result.findings) : null,
    }),
    prepareQuery(db, queries.upsertReviewRunHistory, {
      ...revision,
      metricsJson: metrics === undefined ? null : JSON.stringify(metrics),
    }),
  ])
}

export async function listReviewSummaryJson(db: ManagementDb): Promise<string[]> {
  const rows = await queries.listReviewRuns.run(db)
  return rows.map((row) => row.summaryJson)
}

export async function getReviewFindingsJson(
  db: ManagementDb,
  request: ReviewFindingsRequest,
): Promise<string | null> {
  const row = await queries.getReviewFindings.run(db, revisionKey(request))
  return row?.findingsJson ?? null
}
