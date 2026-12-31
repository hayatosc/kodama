import * as v from 'valibot'
import { managementDb } from '../control-plane/db.ts'
import { reviewSettings } from '../control-plane/review.service.ts'
import type { AgentEnv } from '../env.ts'
import {
  REVIEW_LEASE_MS,
  type ReviewComment,
  type ReviewSessionKey,
  type ReviewSessionRequest,
  type ReviewSessionState,
  type ReviewSettings,
} from '../protocol.ts'
import { isReviewSuggestion } from './reviewer/suggestion.ts'

const prefix = 'review:'
const storageKey = 'review-session'
export const reviewCursorKey = 'work:cursor'
const pendingKey = 'review-pending'
const deliveredKey = 'review-delivered'

export function clearReviewWork(kv: SyncKvStorage): void {
  for (const [name] of Array.from(kv.list({ prefix: 'work:' }))) kv.delete(name)
}

export async function expireReviewWork(storage: DurableObjectStorage): Promise<void> {
  const session = storage.kv.get<Session>(storageKey)
  if (session && typeof session.lease === 'number' && session.lease > Date.now()) {
    await storage.setAlarm(session.lease)
    return
  }
  clearReviewWork(storage.kv)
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
  v.strictObject({ ...key, op: v.literal('start'), head }),
  v.strictObject({ ...key, op: v.literal('read') }),
  v.strictObject({ ...key, op: v.literal('publish'), findings: v.optional(v.array(comment)) }),
  v.strictObject({
    ...key,
    op: v.literal('complete'),
    head,
    delivered: v.optional(v.array(findingId)),
  }),
  v.strictObject({ ...key, op: v.literal('stop') }),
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

function pinnedSettings(current: Session | undefined, request: Start) {
  if (!current || current.state.head !== request.head) return
  const { state, runId, attempt } = current
  // A fresh inference attempt can recover from a broken provider; publication and replies cannot switch.
  if (
    (runId === request.runId && attempt === request.attempt) ||
    state.readyToPublish ||
    state.lastCompletedHead === request.head
  )
    return state.settings
}

export async function startReviewSession(kv: SyncKvStorage, env: AgentEnv, request: Start) {
  const pinned = pinnedSettings(loadSession(kv), request)
  const settings = pinned ?? (await reviewSettings(managementDb(env.MANAGEMENT_DB)))
  // Recheck the attempt and pin after the settings read, which may have yielded to another start.
  return reviewSession(kv, { ...request, settings })
}

export function reviewSession(
  kv: SyncKvStorage,
  request: Exclude<ReviewSessionRequest, Start> | (Start & { settings: ReviewSettings }),
): ReviewSessionState {
  const now = Date.now()
  const current = loadSession(kv)
  const { runId, attempt, op } = request
  if (current === undefined || runId !== current.runId || attempt !== current.attempt) {
    if (op !== 'start' || (current && !newer(request, current))) {
      throw new Error('review_session_stale')
    }
    const previous = current?.state
    const startedAt = previous ? Math.max(now, Date.parse(previous.startedAt) + 1) : now
    clearReviewWork(kv)
    if (previous?.head !== request.head) kv.delete(pendingKey)
    const state = {
      settings: pinnedSettings(current, request) ?? request.settings,
      ...(previous?.head === request.head && previous.readyToPublish && { readyToPublish: true }),
      startedAt: new Date(startedAt).toISOString(),
      head: request.head,
      ...(previous?.lastCompletedHead && { lastCompletedHead: previous.lastCompletedHead }),
    }
    kv.put<Session>(storageKey, { runId, attempt, lease: now + REVIEW_LEASE_MS, state })
    return { ...state, active: true }
  }

  if ((op === 'start' || op === 'complete') && request.head !== current.state.head) {
    throw new Error('review_session_head_mismatch')
  }
  if (typeof current.lease === 'number') {
    if (op === 'start') current.state.settings ??= request.settings
    if (now >= current.lease || op === 'stop') {
      clearReviewWork(kv)
      current.lease = 'stopped'
    } else if (op === 'complete') {
      clearReviewWork(kv)
      if (request.delivered) kv.put(deliveredKey, request.delivered)
      kv.delete(pendingKey)
      delete current.state.readyToPublish
      current.lease = 'completed'
      current.state.lastCompletedHead = current.state.head
    } else {
      if (op === 'publish' && !current.state.readyToPublish && request.findings) {
        kv.put(pendingKey, request.findings)
        current.state.readyToPublish = true
      }
      current.lease = now + REVIEW_LEASE_MS
    }
    kv.put(storageKey, current)
  }
  if (op === 'complete' && current.lease === 'stopped') throw new Error('review_session_inactive')
  if (op === 'publish' && typeof current.lease === 'number') {
    return {
      ...current.state,
      active: true,
      pending: kv.get<ReviewComment[]>(pendingKey),
      delivered: kv.get<string[]>(deliveredKey),
    }
  }
  return { ...current.state, active: typeof current.lease === 'number' }
}
