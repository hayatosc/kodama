import { exports } from 'cloudflare:workers'
import { expect, it } from 'vite-plus/test'
import type { ReviewFinding, ReviewRun } from '../protocol.ts'
import { management } from '../testing/management.ts'
import { createAgentModels } from './models.ts'
import { recordReview, reviewFindings } from './review.service.ts'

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

it('distinguishes live, stopped and expired reviews from clean reviews', async () => {
  const updatedAt = new Date().toISOString()
  const live = { ...run, updatedAt, startedAt: updatedAt, number: 121 }
  const stopped = { ...live, number: 122, result: { failed: true as const } }
  await exports.default.recordReview(live)
  await exports.default.recordReview(stopped)
  expect(await exports.default.listReviews()).toEqual(expect.arrayContaining([live, stopped]))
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
    { result: { phase: 'done' } },
    { result: { phase: 'diff', findings: [] } },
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
