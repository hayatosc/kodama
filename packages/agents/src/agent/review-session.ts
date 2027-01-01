import * as v from 'valibot'
import { managementDb } from '../control-plane/db.ts'
import { upsertLateReviewMetrics, upsertReviewRun } from '../control-plane/review.repository.ts'
import { reviewSettings, reviewMetricsSchema } from '../control-plane/review.service.ts'
import type { AgentEnv } from '../env.ts'
import {
  REVIEW_LEASE_MS,
  type ReviewComment,
  type ReviewMetrics,
  type ReviewSessionKey,
  type ReviewSessionRequest,
  type ReviewSessionState,
  type ReviewSettings,
} from '../protocol.ts'
import { isReviewSuggestion } from './reviewer/suggestion.ts'

const prefix = 'review:'
const storageKey = 'review-session'
export const reviewCursorKey = 'work:cursor'
export const reviewCheckpointKey = 'work:checkpoint'
const pendingKey = 'review-pending'
const deliveredKey = 'review-delivered'

export function clearReviewWork(kv: SyncKvStorage): void {
  const keys = Array.from(kv.list({ prefix: 'work:' }), ([name]) => name)
  for (const name of keys) kv.delete(name)
}

function checkpointReviewWork(kv: SyncKvStorage, metrics?: ReviewMetrics) {
  const cursor = kv.get<{ diff?: unknown }>(reviewCursorKey)
  if (cursor?.diff) {
    if (!metrics) return clearReviewWork(kv)
    kv.put(reviewCheckpointKey, {
      ...cursor,
      nonce: '',
      reusedTurns: metrics.turns + metrics.reusedTurns,
    })
  }
  kv.delete(reviewCursorKey)
}

function workDeadline(session: Session) {
  return typeof session.lease === 'number' ? session.lease : (session.retryUntil ?? 0)
}

const hardDeadline = (state: Session['state']) => Date.parse(state.startedAt) + 29 * 60_000
const publicationReserveMs = 4 * 60_000

export async function recordInterrupted(
  env: AgentEnv,
  { state, watch }: Session,
  lateMetrics?: ReviewMetrics,
) {
  if (!watch || !state.settings) return
  const { repo, title, number } = watch
  const db = managementDb(env.MANAGEMENT_DB)
  const summary = {
    ...state.settings,
    repo,
    title,
    number,
    head: state.head,
    startedAt: state.startedAt,
    updatedAt: new Date(Math.max(Date.parse(state.startedAt) + 1, Date.now())).toISOString(),
    result: { failed: true as const },
  }
  if (lateMetrics) return upsertLateReviewMetrics(db, summary, lateMetrics)
  await upsertReviewRun(db, { ...summary, metrics: state.metrics })
}

export async function expireReviewWork(
  storage: DurableObjectStorage,
  env: AgentEnv,
): Promise<void> {
  const kv = storage.kv
  const session = kv.get<Session>(storageKey)
  if (!session) return clearReviewWork(kv)
  const { watch, state, runId, attempt } = session
  if (watch && session.lease !== 'completed') {
    const deadline = hardDeadline(state)
    if (Date.now() < deadline) return storage.setAlarm(deadline)
    if (typeof session.lease === 'number') {
      checkpointReviewWork(kv, state.metrics)
      session.retryUntil = session.lease
      session.lease = 'stopped'
    }
    state.timedOutRepo = watch.repo
    kv.put(storageKey, session)
    const { number, repositoryId } = watch
    await recordInterrupted(env, session)
    if (kv.get<Session>(storageKey)?.state.startedAt !== state.startedAt) return
    if (env.REVIEW_STATUS) {
      const response = await env.REVIEW_STATUS.fetch(
        'https://review-timeout.internal/api/reviewer',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ repositoryId, number, runId, attempt }),
          signal: AbortSignal.timeout(15_000),
        },
      )
      if (!response.ok) throw new Error('review_timeout_status_failed')
    }
    const latest = kv.get<Session>(storageKey)
    if (latest?.state.startedAt !== state.startedAt) return
    if (latest.watch) {
      delete latest.watch
      kv.put(storageKey, latest)
    }
  }
  if (workDeadline(session) > Date.now()) return storage.setAlarm(workDeadline(session))
  clearReviewWork(kv)
}

const positiveId = v.pipe(v.string(), v.regex(/^[1-9][0-9]*$/))
const key = {
  repositoryId: positiveId,
  number: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  runId: positiveId,
  attempt: positiveId,
}
const head = v.pipe(v.string(), v.regex(/^\S+$/))
const findingId = v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/))
const base = v.pipe(v.string(), v.regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/))
const pull = v.strictObject({
  repo: v.pipe(v.string(), v.regex(/^[\w-]+\/[\w.-]+$/)),
  title: v.pipe(
    v.string(),
    v.check((value) => value.trim().length > 0),
  ),
  base,
})
const comment = v.pipe(
  v.strictObject({
    id: findingId,
    path: v.pipe(v.string(), v.nonEmpty()),
    line: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
    side: v.picklist(['LEFT', 'RIGHT']),
    severity: v.picklist(['low', 'medium', 'high']),
    message: v.pipe(v.string(), v.trim(), v.nonEmpty()),
    suggestion: v.optional(v.unknown()),
  }),
  v.transform(({ suggestion, ...item }) =>
    isReviewSuggestion(item.side, suggestion) ? { ...item, suggestion } : item,
  ),
)
export const ReviewSessionSchema = v.variant('op', [
  v.strictObject({ ...key, op: v.literal('start'), head, pull: v.optional(pull) }),
  v.strictObject({ ...key, op: v.literal('read') }),
  v.strictObject({
    ...key,
    op: v.literal('publish'),
    findings: v.optional(v.array(comment)),
    metrics: v.optional(reviewMetricsSchema),
  }),
  v.strictObject({
    ...key,
    op: v.literal('complete'),
    head,
    base: v.optional(base),
    delivered: v.optional(v.array(findingId)),
  }),
  v.strictObject({ ...key, op: v.literal('stop'), reported: v.optional(v.literal(true)) }),
])

export function reviewSessionObjectName({ repositoryId, number }: ReviewSessionKey): string {
  return `${prefix}${repositoryId}:${number}`
}

export function isReviewSessionObjectName(name: string): boolean {
  return name.startsWith(prefix)
}

interface Session {
  runId: string
  attempt: string
  lease: number | 'stopped' | 'completed'
  retryUntil?: number
  watch?: { repo: string; title: string; repositoryId: string; number: number }
  state: Omit<ReviewSessionState, 'active'>
}

// An attempt can only advance its own run. A rerun of an older workflow cannot prove freshness.
function newer(request: ReviewSessionKey, current: Session): boolean {
  return request.runId === current.runId
    ? BigInt(request.attempt) > BigInt(current.attempt)
    : BigInt(request.runId) > BigInt(current.runId)
}

function loadSession(kv: SyncKvStorage) {
  const current = kv.get<Session>(storageKey)
  // Before session pinning, only an in-progress cursor retained the original selection.
  if (current && !current.state.settings) {
    const cursor = kv.get<{ settings: ReviewSettings }>(reviewCursorKey)
    if (cursor) current.state.settings = cursor.settings
  }
  return current
}

type Start = Extract<ReviewSessionRequest, { op: 'start' }>
type Step = ReviewSessionKey & {
  op: 'step'
  stale?: boolean
  metrics?: ReviewMetrics
  skipped?: 'review_diff_too_large'
}

function pinnedSettings(current: Session | undefined, request: Start) {
  if (!current || current.state.head !== request.head) return
  const { state, runId, attempt } = current
  // A fresh inference attempt can recover from a broken provider; publication and replies cannot switch.
  if (
    (runId === request.runId && attempt === request.attempt) ||
    (state.readyToPublish && state.base === request.pull?.base) ||
    state.lastCompletedHead === request.head
  )
    return state.settings
}

export async function startReviewSession(
  storage: DurableObjectStorage,
  env: AgentEnv,
  request: Start,
) {
  const kv = storage.kv
  const pinned = pinnedSettings(loadSession(kv), request)
  const settings = pinned ?? (await reviewSettings(managementDb(env.MANAGEMENT_DB)))
  // Recheck the attempt and pin after the settings read, which may have yielded to another start.
  const previous = loadSession(kv)
  if (previous?.watch && previous.lease !== 'completed' && newer(request, previous))
    await recordInterrupted(env, previous)
  const state = reviewSession(kv, { ...request, settings })
  if (state.base && (state.active || !previous?.state.base))
    await storage.setAlarm(hardDeadline(state))
  else if (state.active) await storage.setAlarm(Date.now() + REVIEW_LEASE_MS)
  return state
}

function watchPull(request: Start, state: Session['state']) {
  if (!request.pull) return
  const { repo, title, base } = request.pull
  state.base = base
  state.inferenceDeadline = hardDeadline(state) - publicationReserveMs
  return { repo, title, number: request.number, repositoryId: request.repositoryId }
}

export function reviewSession(
  kv: SyncKvStorage,
  request: Exclude<ReviewSessionRequest, Start> | (Start & { settings: ReviewSettings }) | Step,
): ReviewSessionState & { attempt?: Session } {
  const now = Date.now()
  const current = loadSession(kv)
  const { runId, attempt, op } = request
  if (current === undefined || runId !== current.runId || attempt !== current.attempt) {
    if (op !== 'start' || (current && !newer(request, current))) {
      throw new Error('review_session_stale')
    }
    const previous = current?.state
    const startedAt = previous ? Math.max(now, Date.parse(previous.startedAt) + 1) : now
    const settings = pinnedSettings(current, request) ?? request.settings
    const sameHead =
      previous?.head === request.head &&
      (!previous.base || !request.pull || previous.base === request.pull.base)
    if (
      current &&
      sameHead &&
      !previous.readyToPublish &&
      previous.lastCompletedHead !== request.head &&
      previous.settings?.provider === settings.provider &&
      previous.settings.modelId === settings.modelId &&
      workDeadline(current) > now
    )
      checkpointReviewWork(kv, previous.metrics)
    else clearReviewWork(kv)
    const replay = sameHead && previous.readyToPublish && previous.base === request.pull?.base
    if (!replay) kv.delete(pendingKey)
    const state = {
      settings,
      ...(replay && { readyToPublish: true }),
      startedAt: new Date(startedAt).toISOString(),
      head: request.head,
      ...(previous?.lastCompletedHead && { lastCompletedHead: previous.lastCompletedHead }),
      ...(previous?.lastCompletedBase && { lastCompletedBase: previous.lastCompletedBase }),
    }
    const watch = watchPull(request, state)
    kv.put<Session>(storageKey, { runId, attempt, lease: now + REVIEW_LEASE_MS, state, watch })
    return { ...state, active: true }
  }

  if ((op === 'start' || op === 'complete') && request.head !== current.state.head) {
    throw new Error('review_session_head_mismatch')
  }
  if (typeof current.lease === 'number') {
    if (op === 'start') {
      current.state.settings ??= request.settings
      if (request.pull && !current.state.base && current.state.readyToPublish) {
        kv.delete(pendingKey)
        delete current.state.readyToPublish
      }
      current.watch ??= watchPull(request, current.state)
    }
    if (now >= current.lease) {
      clearReviewWork(kv)
      current.lease = 'stopped'
    } else if (op === 'stop') {
      checkpointReviewWork(kv, current.state.metrics)
      current.retryUntil = current.lease
      current.lease = 'stopped'
    } else if (op === 'complete') {
      clearReviewWork(kv)
      if (request.delivered) kv.put(deliveredKey, request.delivered)
      kv.delete(pendingKey)
      delete current.state.readyToPublish
      current.lease = 'completed'
      if (!current.state.skipped && current.state.lastCompletedHead !== current.state.head) {
        current.state.lastCompletedHead = current.state.head
        if (request.base) current.state.lastCompletedBase = request.base
        else delete current.state.lastCompletedBase
      }
    } else {
      if (op === 'step') {
        if (
          current.state.skipped ||
          current.state.readyToPublish ||
          current.state.head === current.state.lastCompletedHead
        )
          throw new Error('review_session_inactive')
        if (request.stale) throw new Error('review_step_stale')
        if (request.skipped) {
          current.state.skipped = request.skipped
          clearReviewWork(kv)
        }
      }
      if ((op === 'step' || op === 'publish') && request.metrics)
        current.state.metrics = request.metrics
      if (op === 'publish' && !current.state.readyToPublish && request.findings) {
        kv.put(pendingKey, request.findings)
        current.state.readyToPublish = true
        clearReviewWork(kv)
      }
      current.lease = now + REVIEW_LEASE_MS
    }
    kv.put(storageKey, current)
  }
  if (op === 'stop' && request.reported && current.lease === 'stopped') {
    delete current.watch
    delete current.state.timedOutRepo
    kv.put(storageKey, current)
  }
  if (
    (op === 'complete' && current.lease === 'stopped') ||
    (op === 'stop' && current.lease === 'completed')
  )
    throw new Error('review_session_inactive')
  if (op === 'publish' && typeof current.lease === 'number') {
    return {
      ...current.state,
      active: true,
      pending: kv.get<ReviewComment[]>(pendingKey),
      delivered: kv.get<string[]>(deliveredKey),
    }
  }
  return {
    ...current.state,
    active: typeof current.lease === 'number',
    ...(op === 'step' && current.watch && { attempt: current }),
  }
}
