import * as v from 'valibot'
import type { ReviewSessionKey, ReviewSessionRequest, ReviewSessionState } from '../protocol.ts'

const prefix = 'review:'
const storageKey = 'review-session'
const leaseMs = 45 * 60_000

const positiveId = v.pipe(v.string(), v.regex(/^[1-9][0-9]*$/))
const key = {
  repositoryId: positiveId,
  number: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  runId: positiveId,
  attempt: positiveId,
}
const head = v.pipe(v.string(), v.regex(/^\S+$/))
export const ReviewSessionSchema = v.variant('op', [
  v.strictObject({ ...key, op: v.literal('start'), head }),
  v.strictObject({ ...key, op: v.literal('read') }),
  v.strictObject({ ...key, op: v.literal('complete'), head }),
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

export function reviewSession(
  kv: SyncKvStorage,
  request: ReviewSessionRequest,
): ReviewSessionState {
  const now = Date.now()
  const current = kv.get<Session>(storageKey)
  const { runId, attempt, op } = request
  if (current === undefined || runId !== current.runId || attempt !== current.attempt) {
    if (op !== 'start' || (current && !newer(request, current))) {
      throw new Error('review_session_stale')
    }
    const previous = current?.state
    const startedAt = previous ? Math.max(now, Date.parse(previous.startedAt) + 1) : now
    const state = {
      startedAt: new Date(startedAt).toISOString(),
      head: request.head,
      ...(previous?.lastCompletedHead && { lastCompletedHead: previous.lastCompletedHead }),
    }
    kv.put<Session>(storageKey, { runId, attempt, lease: now + leaseMs, state })
    return { ...state, active: true }
  }

  if ((op === 'start' || op === 'complete') && request.head !== current.state.head) {
    throw new Error('review_session_head_mismatch')
  }
  if (typeof current.lease === 'number') {
    if (now >= current.lease || op === 'stop') {
      current.lease = 'stopped'
    } else if (op === 'complete') {
      current.lease = 'completed'
      current.state.lastCompletedHead = current.state.head
    } else {
      current.lease = now + leaseMs
    }
    kv.put(storageKey, current)
  }
  if (op === 'complete' && current.lease === 'stopped') throw new Error('review_session_inactive')
  return { ...current.state, active: typeof current.lease === 'number' }
}
