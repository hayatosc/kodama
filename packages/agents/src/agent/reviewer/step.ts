import type { AssistantMessage } from '@earendil-works/pi-ai'
import { reviewTurn } from '../../control-plane/review-turn.service.ts'
import type { AgentEnv } from '../../env.ts'
import {
  REVIEW_LEASE_MS,
  type ReviewLookup,
  type ReviewLookupResult,
  type ReviewPatch,
  type ReviewSessionKey,
  type ReviewStep,
  type ReviewStepResult,
  type ReviewTurnRequest,
} from '../../protocol.ts'
import { clearReviewWork, reviewCursorKey, reviewSession } from '../review-session.ts'
import { runReview } from './engine.ts'

type Start = Extract<ReviewStep, { op: 'begin' }>
type Cursor = Start & { nonce: string; diff?: { base: string; count: number; waiting: string[] } }
const chunkSize = 1_000_000

function storeFiles(kv: SyncKvStorage, files: ReviewPatch[]) {
  const data = new TextEncoder().encode(JSON.stringify(files))
  if (data.length > 12_000_000) throw new Error('review_diff_too_large')
  let count = 0
  for (let i = 0; i < data.length; i += chunkSize) {
    kv.put(`work:patch:${count++}`, data.slice(i, i + chunkSize))
  }
  return count
}

function loadFiles(kv: SyncKvStorage, count: number): ReviewPatch[] {
  const decoder = new TextDecoder()
  let text = ''
  for (let i = 0; i < count; i++) {
    const bytes = kv.get<Uint8Array>(`work:patch:${i}`)
    if (!bytes) throw new Error('review_diff_missing')
    text += decoder.decode(bytes, { stream: true })
  }
  return JSON.parse(text + decoder.decode())
}

export async function reviewStep(
  storage: DurableObjectStorage,
  env: AgentEnv,
  key: ReviewSessionKey,
  input: ReviewStep,
): Promise<ReviewStepResult> {
  const kv = storage.kv
  function active() {
    const session = reviewSession(kv, { ...key, op: 'read' })
    if (!session.active || session.readyToPublish || session.head === session.lastCompletedHead)
      throw new Error('review_session_inactive')
    return session
  }
  const { head, settings } = active()
  const cursor = kv.get<Cursor>(reviewCursorKey)
  if (input.op === 'begin') {
    if (cursor) throw new Error('review_already_started')
    if (
      settings &&
      (input.settings.provider !== settings.provider || input.settings.modelId !== settings.modelId)
    )
      throw new Error('review_model_mismatch')
    const nonce = crypto.randomUUID()
    kv.put<Cursor>(reviewCursorKey, { ...input, settings: settings ?? input.settings, nonce })
    await storage.setAlarm(Date.now() + REVIEW_LEASE_MS)
    return { phase: 'diff', nonce }
  }
  if (!cursor || !cursor.nonce || cursor.nonce !== input.nonce) throw new Error('review_step_stale')
  if (!settings) throw new Error('review_model_mismatch')
  let files: ReviewPatch[]
  if (input.op === 'diff') {
    if (cursor.diff) throw new Error('review_unexpected_diff')
    files = input.files
    cursor.diff = { base: input.base, count: storeFiles(kv, files), waiting: [] }
  } else {
    if (!cursor.diff || input.results.length !== cursor.diff.waiting.length)
      throw new Error('review_result_count')
    files = loadFiles(kv, cursor.diff.count)
    for (const [i, slot] of cursor.diff.waiting.entries()) kv.put(slot, input.results[i])
  }
  const { base } = cursor.diff
  cursor.nonce = ''
  kv.put(reviewCursorKey, cursor)

  // Replay each branch's recorded calls, never the model requests or Git reads themselves.
  const pause = new Error('review_needs_input')
  const progress: { phase: 'initial' | 'trace' | 'sweep' } = { phase: 'initial' }
  for (const round of [0, 1]) {
    const offsets = new Map<string, number>()
    const turns = new Map<string, { request: ReviewTurnRequest; sessionId: string }>()
    const lookups = new Map<string, ReviewLookup>()
    function slot(lane: string, type: string) {
      const index = offsets.get(lane) ?? 0
      offsets.set(lane, index + 1)
      return `work:${lane}:${index}:${type}`
    }
    try {
      const findings = await runReview({
        base,
        head,
        files,
        ci: cursor.ci,
        progress: async (phase) => {
          progress.phase = phase
        },
        complete: async (request, lane) => {
          const id = slot(lane, 'turn')
          const answer = kv.get<AssistantMessage>(id)
          if (answer) return answer
          const sessionKey = `work:${lane}:session`
          let sessionId = kv.get<string>(sessionKey)
          if (!sessionId) {
            sessionId = crypto.randomUUID()
            kv.put(sessionKey, sessionId)
          }
          turns.set(id, { request: { ...request, ...cursor.settings }, sessionId })
          throw pause
        },
        lookup: async (name, args, lane) => {
          const id = slot(lane, 'lookup')
          const result = kv.get<ReviewLookupResult>(id)
          if (result) return result
          lookups.set(id, { name, args })
          throw pause
        },
      })
      active()
      reviewSession(kv, { ...key, op: 'publish', findings })
      clearReviewWork(kv)
      return { phase: 'publish' }
    } catch (error) {
      if (error !== pause) throw error
    }
    active()
    if (round === 0 && turns.size) {
      const answers = await Promise.all(
        Array.from(turns, async ([id, { request, sessionId }]) => ({
          id,
          answer: await reviewTurn(env, request, sessionId, settings),
        })),
      )
      active()
      for (const { id, answer } of answers) kv.put(id, answer)
      continue
    }
    cursor.nonce = crypto.randomUUID()
    cursor.diff.waiting = [...lookups.keys()]
    kv.put(reviewCursorKey, cursor)
    return { phase: progress.phase, nonce: cursor.nonce, commands: [...lookups.values()] }
  }
  throw new Error('review_step_incomplete')
}
