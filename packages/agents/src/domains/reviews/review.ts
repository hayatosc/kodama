import * as v from 'valibot'
import {
  REVIEW_LEASE_MS,
  type ReviewFinding,
  type ReviewSettings,
  type ReviewSummary,
} from '../../protocol.ts'
import { parseInput, ProviderIdSchema } from '../../protocol/validation/common.ts'
import type { ManagementDb } from '../registry/db.ts'
import { findSettingJson, upsertSetting } from '../registry/settings.ts'
import type { ManagementCall } from '../registry/call.ts'
import { prepareQuery } from '../../shared/reylo.ts'
import type { ReviewFindingsRequest, ReviewMetrics, ReviewRun } from '../../protocol.ts'
import { queries } from '../registry/queries/index.ts'

const settingsKey = 'review_settings'
const text = v.pipe(
  v.string(),
  v.check((value) => value.trim().length > 0),
)
const positiveInteger = v.pipe(v.number(), v.safeInteger(), v.minValue(1))
const utcTimestamp = v.pipe(
  v.string(),
  v.isoTimestamp(),
  v.endsWith('Z'),
  v.check(
    (value) =>
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().startsWith(value.slice(0, 19)),
  ),
)
const settingsSchema = v.strictObject({ provider: ProviderIdSchema, modelId: text })
const findingSchema = v.pipe(
  v.strictObject({
    id: text,
    severity: v.picklist(['high', 'medium', 'low']),
    path: text,
    line: positiveInteger,
    message: text,
    state: v.picklist(['open', 'fixed', 'rejected']),
    evidence: v.optional(text),
  }),
  v.check((finding) => finding.state === 'open' || finding.evidence !== undefined),
)
const findingsSchema = v.pipe(
  v.array(findingSchema),
  v.check((items) => new Set(items.map((item) => item.id)).size === items.length),
)
const revisionSchema = v.strictObject({
  repo: v.pipe(v.string(), v.regex(/^[\w-]+\/[\w.-]+$/)),
  number: positiveInteger,
  startedAt: utcTimestamp,
  updatedAt: utcTimestamp,
})
const metadata = {
  ...settingsSchema.entries,
  ...revisionSchema.entries,
  title: text,
  head: text,
}
const progressSchema = v.strictObject({
  phase: v.picklist(['diff', 'initial', 'trace', 'sweep', 'publish']),
})
const failed = v.strictObject({ failed: v.literal(true) })
const skipped = v.optional(v.literal('review_diff_too_large'))
const count = v.pipe(v.number(), v.safeInteger(), v.minValue(0))
export const reviewMetricsSchema = v.strictObject({
  turns: count,
  inputTokens: count,
  outputTokens: count,
  cacheReadTokens: count,
  cacheWriteTokens: count,
  costUsd: v.pipe(v.number(), v.finite(), v.minValue(0)),
  files: count,
  lines: count,
  reusedTurns: count,
})
const runSchema = v.strictObject({
  ...metadata,
  metrics: v.optional(reviewMetricsSchema),
  result: v.union([progressSchema, failed, v.strictObject({ findings: findingsSchema, skipped })]),
})
const summarySchema = v.strictObject({
  ...metadata,
  result: v.union([progressSchema, failed, v.strictObject({ total: count, open: count, skipped })]),
})

type ReviewCall = Pick<ManagementCall, 'db' | 'models'>

function requireReviewModel(call: ReviewCall, { provider, modelId }: ReviewSettings): void {
  if (!call.models.getModel(provider, modelId)) throw new Error('review_model_unknown')
}

export async function reviewSettings(db: ManagementDb): Promise<ReviewSettings> {
  const stored = await findSettingJson(db, settingsKey)
  return stored === undefined
    ? { provider: 'meta', modelId: 'muse-ember-1.1' }
    : parseInput(settingsSchema, JSON.parse(stored))
}

export async function setReviewSettings(
  call: ReviewCall,
  request: unknown,
): Promise<ReviewSettings> {
  const settings = parseInput(settingsSchema, request)
  requireReviewModel(call, settings)
  await upsertSetting(call.db, settingsKey, JSON.stringify(settings))
  return settings
}

export async function listReviews(db: ManagementDb): Promise<ReviewSummary[]> {
  const summaries = await listReviewSummaryJson(db)
  const expired = Date.now() - REVIEW_LEASE_MS
  return summaries.map((json) => {
    const summary = parseInput(summarySchema, JSON.parse(json))
    if ('phase' in summary.result && Date.parse(summary.updatedAt) < expired)
      summary.result = { failed: true }
    return summary
  })
}

export async function reviewFindings(
  db: ManagementDb,
  request: unknown,
): Promise<ReviewFinding[] | null> {
  const json = await getReviewFindingsJson(db, parseInput(revisionSchema, request))
  return json === null ? null : parseInput(findingsSchema, JSON.parse(json))
}

export async function recordReview(call: ReviewCall, request: unknown): Promise<void> {
  const run = parseInput(runSchema, request)
  requireReviewModel(call, run)
  await upsertReviewRun(call.db, run)
}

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
          skipped: result.skipped,
          total: result.findings.length,
          open: result.findings.filter((finding) => finding.state === 'open').length,
        },
  }
  const snapshot = {
    ...revisionKey(run),
    summaryJson: JSON.stringify(summary),
    findingsJson: 'findings' in result ? JSON.stringify(result.findings) : null,
  }
  // An older attempt can still advance its own history after the dashboard has moved on.
  await db.batch([
    prepareQuery(db, queries.upsertReviewRun, snapshot),
    prepareQuery(db, queries.upsertReviewRunHistory, {
      ...snapshot,
      metricsJson: metrics === undefined ? null : JSON.stringify(metrics),
    }),
  ])
}

export async function upsertLateReviewMetrics(
  db: ManagementDb,
  summary: ReviewSummary,
  metrics: ReviewMetrics,
): Promise<void> {
  await queries.upsertLateReviewMetrics.run(db, {
    ...revisionKey(summary),
    summaryJson: JSON.stringify(summary),
    metricsJson: JSON.stringify(metrics),
  })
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
