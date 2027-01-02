import { exports } from 'cloudflare:workers'
import { expect, it } from 'vite-plus/test'
import { parseJsonValue } from '../../shared/reylo.ts'
import type { ReviewFinding, ReviewMetrics, ReviewRun } from '../../protocol.ts'
import { management } from '../../testing/management.ts'
import { createAgentModels } from '../model-catalog/models.ts'
import { recordReview, reviewFindings } from './review.ts'

const meta = { provider: 'meta', modelId: 'muse-ember-1.1' }
const run: ReviewRun = {
  ...meta,
  repo: 'owner/project',
  number: 42,
  title: 'Update the search page',
  head: '75f102a',
  startedAt: '2026-04-03T12:00:00Z',
  updatedAt: '2026-04-03T12:00:00Z',
  result: { phase: 'diff' },
}
const metrics: ReviewMetrics = {
  turns: 2,
  inputTokens: 150,
  outputTokens: 80,
  cacheReadTokens: 40,
  cacheWriteTokens: 0,
  costUsd: 0.002,
  files: 3,
  lines: 17,
  reusedTurns: 1,
}
const finding: ReviewFinding = {
  id: 'offset',
  severity: 'high',
  path: 'src/search.ts',
  line: 12,
  message: 'The offset skips the first page.',
  state: 'fixed',
  evidence: 'Page one now starts at zero.',
}

it('defaults to Meta and persists only catalog chat models without requiring credentials', async () => {
  expect(await exports.default.reviewSettings()).toEqual(meta)
  const other = { provider: 'openai', modelId: 'gpt-4o-mini' }
  expect(await exports.default.setReviewSettings(other)).toEqual(other)
  for (const invalid of [
    { ...meta, provider: 'openai' },
    { provider: 'baseten', modelId: 'decision-models/baseten-bison-latest' },
  ]) {
    await expect(Promise.resolve(exports.default.setReviewSettings(invalid))).rejects.toThrow(
      'review_model_unknown',
    )
  }
  expect(await exports.default.reviewSettings()).toEqual(other)
  expect(await exports.default.setReviewSettings(meta)).toEqual(meta)
})

function revision({ repo, number, startedAt, updatedAt }: ReviewRun) {
  return { repo, number, startedAt, updatedAt }
}

it('lists only the latest summary per pull request and reads findings by revision', async () => {
  expect(await exports.default.listReviews()).toEqual([])
  expect(await exports.default.reviewFindings(revision(run))).toBeNull()
  await exports.default.recordReview(run)
  expect(await exports.default.listReviews()).toEqual([{ ...run, result: { failed: true } }])
  expect(await exports.default.reviewFindings(revision(run))).toBeNull()
  const otherRepo = { ...run, repo: 'owner/other' }
  const otherPr = { ...run, number: 43, updatedAt: '2026-04-03T12:00:00.001Z' }
  const open: ReviewFinding = {
    id: 'missing-test',
    severity: 'low',
    path: 'src/search.test.ts',
    line: 3,
    message: 'Cover the first page.',
    state: 'open',
  }
  const completed = {
    ...run,
    updatedAt: '2026-04-03T12:00:01Z',
    result: { findings: [finding, open] },
  }
  await exports.default.recordReview(otherRepo)
  await exports.default.recordReview(otherPr)
  await exports.default.recordReview(completed)
  await exports.default.recordReview(run)
  await exports.default.recordReview({ ...run, updatedAt: completed.updatedAt })
  expect(await exports.default.listReviews()).toEqual([
    { ...completed, result: { total: 2, open: 1 } },
    { ...otherPr, result: { failed: true } },
    { ...otherRepo, result: { failed: true } },
  ])
  expect(await exports.default.reviewFindings(revision(run))).toBeNull()
  expect(await exports.default.reviewFindings(revision(completed))).toEqual([finding, open])
  expect(
    await exports.default.reviewFindings({
      ...revision(completed),
      startedAt: '2026-04-03T11:59:59Z',
    }),
  ).toBeNull()

  const next = {
    ...run,
    head: 'e24dc01',
    startedAt: '2026-04-03T12:01:00Z',
    updatedAt: '2026-04-03T12:01:10Z',
    result: { findings: [] },
  }
  await exports.default.recordReview(next)
  await exports.default.recordReview({ ...completed, updatedAt: '2026-04-03T12:02:00Z' })
  expect(await exports.default.listReviews()).toEqual([
    { ...next, result: { total: 0, open: 0 } },
    { ...otherPr, result: { failed: true } },
    { ...otherRepo, result: { failed: true } },
  ])
  expect(await exports.default.reviewFindings(revision(completed))).toBeNull()
  expect(await exports.default.reviewFindings(revision(next))).toEqual([])
})

it('stores skipped reviews separately from clean reviews and preserves prior findings', async () => {
  const skipped = 'review_diff_too_large'
  const empty = { ...run, number: 128 }
  const previous = { ...run, number: 129 }
  const findings: ReviewFinding[] = [{ ...finding, state: 'open', evidence: undefined }]
  await exports.default.recordReview({ ...empty, result: { skipped, findings: [] } })
  await exports.default.recordReview({ ...previous, result: { skipped, findings } })
  const summary = { ...previous, result: { skipped, total: 1, open: 1 } }
  expect(await exports.default.listReviews()).toEqual(
    expect.arrayContaining([{ ...empty, result: { skipped, total: 0, open: 0 } }, summary]),
  )
  expect(await exports.default.reviewFindings(revision(empty))).toEqual([])
  expect(await exports.default.reviewFindings(revision(previous))).toEqual(findings)
  const history = await management
    .prepare('SELECT summary_json FROM review_run_history WHERE repo=? AND pr_number=?')
    .bind(previous.repo, previous.number)
    .first<string>('summary_json')
  expect(parseJsonValue(history ?? 'null')).toEqual(summary)
})

it('keeps late findings and only backfills missing metrics for equal history revisions', async () => {
  const first = { ...run, number: 123, updatedAt: '2026-04-03T12:00:10Z' }
  const second = {
    ...first,
    head: 'e24dc01',
    startedAt: '2026-04-03T12:01:00Z',
    updatedAt: '2026-04-03T12:01:01Z',
  }
  const progress = {
    ...second,
    updatedAt: '2026-04-03T12:01:02Z',
    result: { phase: 'trace' },
  } as const
  const usage = { ...metrics, turns: 3, costUsd: 0.004 }
  const initial = { ...first, updatedAt: first.startedAt }
  await exports.default.recordReview(initial)
  await exports.default.recordReview({ ...second, metrics })
  await exports.default.recordReview({ ...progress, metrics: usage })
  await exports.default.recordReview({ ...progress, metrics })
  const later = { ...progress, updatedAt: '2026-04-03T12:01:03Z' }
  await exports.default.recordReview({ ...later, metrics })
  const latest = { ...progress, updatedAt: '2026-04-03T12:01:04Z' }
  await exports.default.recordReview({ ...latest, metrics: { ...usage, inputTokens: 1 } })
  await exports.default.recordReview({ ...first, result: { findings: [finding] } })
  await exports.default.recordReview({ ...initial, result: { findings: [] }, metrics: usage })
  await exports.default.recordReview({ ...first, metrics })
  await exports.default.recordReview({ ...first, metrics: usage })
  await exports.default.recordReview({ ...first, updatedAt: '2026-04-03T12:01:03Z' })
  expect(await exports.default.listReviews()).toContainEqual({
    ...latest,
    result: { failed: true },
  })
  expect(await exports.default.reviewFindings(revision(first))).toBeNull()

  const failed = {
    ...second,
    startedAt: '2026-04-03T12:30:00Z',
    updatedAt: '2026-04-03T12:30:04Z',
    result: { failed: true },
  } as const
  await exports.default.recordReview({ ...failed, metrics })
  const { results } = await management
    .prepare(
      `SELECT summary_json, findings_json, metrics_json FROM review_run_history
       WHERE repo = ? AND pr_number = ? ORDER BY started_at`,
    )
    .bind(first.repo, first.number)
    .all<{ summary_json: string; findings_json: string | null; metrics_json: string }>()
  expect(
    results.map((row) => ({
      summary: parseJsonValue(row.summary_json),
      findings: row.findings_json && parseJsonValue(row.findings_json),
      metrics: parseJsonValue(row.metrics_json),
    })),
  ).toEqual([
    { summary: { ...first, result: { total: 1, open: 0 } }, findings: [finding], metrics },
    { summary: latest, findings: null, metrics: usage },
    { summary: failed, findings: null, metrics },
  ])
})

it('only promotes progress to a terminal result on a timestamp tie', async () => {
  const progress = { ...run, number: 124, updatedAt: new Date().toISOString() }
  const completed = { ...progress, result: { findings: [finding] }, metrics }
  const failed = { ...progress, number: 125, result: { failed: true } } as const
  await exports.default.recordReview(progress)
  await exports.default.recordReview(completed)
  await exports.default.recordReview({ ...completed, result: { findings: [] } })
  await exports.default.recordReview({ ...progress, number: failed.number })
  await exports.default.recordReview(failed)
  await exports.default.recordReview({ ...completed, number: failed.number })

  const summary = { ...progress, result: { total: 1, open: 0 } }
  expect(await exports.default.listReviews()).toEqual(expect.arrayContaining([summary, failed]))
  expect(await exports.default.reviewFindings(revision(progress))).toEqual([finding])
  expect(await exports.default.reviewFindings(revision(failed))).toBeNull()
  const { results } = await management
    .prepare(
      `SELECT summary_json, findings_json, metrics_json FROM review_run_history
       WHERE repo = ? AND pr_number IN (?, ?) ORDER BY pr_number`,
    )
    .bind(run.repo, progress.number, failed.number)
    .all<{ summary_json: string; findings_json: string | null; metrics_json: string }>()
  expect(results.map((row) => parseJsonValue(row.summary_json))).toEqual([summary, failed])
  expect(results.map((row) => row.findings_json && parseJsonValue(row.findings_json))).toEqual([
    [finding],
    null,
  ])
  expect(results.map((row) => parseJsonValue(row.metrics_json))).toEqual([metrics, metrics])
})

it('distinguishes live, stopped and expired reviews from clean reviews', async () => {
  const updatedAt = new Date().toISOString()
  const live = { ...run, updatedAt, startedAt: updatedAt, number: 121 }
  const stopped = { ...live, number: 122, result: { failed: true as const } }
  await exports.default.recordReview(live)
  await exports.default.recordReview(stopped)
  const stale = {
    ...live,
    number: stopped.number,
    updatedAt: new Date(Date.parse(updatedAt) + 1000).toISOString(),
  }
  await exports.default.recordReview(stale)
  await exports.default.recordReview({ ...stale, result: { findings: [finding] } })
  expect(await exports.default.listReviews()).toEqual(expect.arrayContaining([live, stopped]))
  const snapshot = await management
    .prepare(
      'SELECT summary_json, findings_json FROM review_run_history WHERE repo=? AND pr_number=?',
    )
    .bind(stopped.repo, stopped.number)
    .first<{ summary_json: string; findings_json: string | null }>()
  expect(parseJsonValue(snapshot?.summary_json ?? 'null')).toEqual(stopped)
  expect(snapshot?.findings_json).toBeNull()
  const retry = { ...stale, startedAt: stale.updatedAt }
  await exports.default.recordReview(retry)
  expect(await exports.default.listReviews()).toContainEqual(retry)
})

it('keeps dashboard and history aligned when publication fails after the findings write', async () => {
  const published = { ...run, number: 127, result: { findings: [finding] } }
  const failed = {
    ...published,
    result: { failed: true },
    updatedAt: new Date(Date.parse(published.updatedAt) + 1).toISOString(),
  } as const
  await exports.default.recordReview({ ...published, metrics })
  await exports.default.recordReview(failed)
  expect(await exports.default.listReviews()).toContainEqual(failed)
  const history = await management
    .prepare(
      'SELECT summary_json, findings_json, metrics_json FROM review_run_history WHERE repo=? AND pr_number=?',
    )
    .bind(failed.repo, failed.number)
    .first<{ summary_json: string; findings_json: string | null; metrics_json: string }>()
  expect(parseJsonValue(history?.summary_json ?? 'null')).toEqual(failed)
  expect(history?.findings_json).toBeNull()
  expect(parseJsonValue(history?.metrics_json ?? 'null')).toEqual(metrics)
})

it('rejects malformed or over-specified findings requests', async () => {
  for (const invalid of [
    { repo: 'no-owner' },
    { number: 1.5 },
    { startedAt: undefined },
    { updatedAt: 'not-a-date' },
    { updatedAt: '2026-04-03T11:59:59Z' },
    { title: run.title },
  ]) {
    await expect(reviewFindings(management, { ...revision(run), ...invalid })).rejects.toThrow()
  }
})

it('rejects invalid snapshots without changing the dashboard', async () => {
  const before = await exports.default.listReviews()
  const call = { db: management, models: createAgentModels() }
  for (const invalid of [
    { repo: 'no-owner' },
    { number: 0 },
    { head: ' ' },
    { modelId: 'missing' },
    { updatedAt: '2026-02-31T00:00:00Z' },
    { updatedAt: '2026-04-03T12:01:00+01:00' },
    { updatedAt: '2026-04-03T11:59:59Z' },
    { metrics: { ...metrics, turns: 1.5 } },
    { metrics: { ...metrics, inputTokens: -1 } },
    { metrics: { ...metrics, costUsd: Number.POSITIVE_INFINITY } },
    { metrics: { ...metrics, costUsd: -0.1 } },
    { metrics: { ...metrics, files: undefined } },
    { result: { phase: 'done' } },
    { result: { phase: 'diff', findings: [] } },
    { result: { skipped: 'review_diff_too_large' } },
    { result: { skipped: 'unknown', findings: [] } },
    { result: { findings: [finding, finding] } },
    { result: { findings: [{ ...finding, line: 0 }] } },
    { result: { findings: [{ ...finding, state: 'pending' }] } },
    { result: { findings: [{ ...finding, evidence: undefined }] } },
    { result: { findings: [{ ...finding, state: 'rejected', evidence: ' ' }] } },
  ]) {
    await expect(recordReview(call, { ...run, ...invalid })).rejects.toThrow()
  }
  expect(await exports.default.listReviews()).toEqual(before)
})
