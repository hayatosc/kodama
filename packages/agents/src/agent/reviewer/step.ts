import type { AssistantMessage } from '@earendil-works/pi-ai'
import { reviewTurn } from '../../control-plane/review-turn.service.ts'
import type { AgentEnv } from '../../env.ts'
import { sha256Hex } from '../../lib/hash.ts'
import { stableArgsJson } from '../../lib/stable-args-json.ts'
import {
  REVIEW_DIFF_BYTES,
  REVIEW_LEASE_MS,
  type ReviewLookup,
  type ReviewLookupResult,
  type ReviewMetrics,
  type ReviewPatch,
  type ReviewSessionKey,
  type ReviewStep,
  type ReviewStepResult,
  type ReviewTurnRequest,
} from '../../protocol.ts'
import {
  clearReviewWork,
  recordInterrupted,
  reviewCheckpointKey,
  reviewCursorKey,
  reviewSession,
} from '../review-session.ts'
import { runReview } from './engine.ts'

type Start = Extract<ReviewStep, { op: 'begin' }>
const replayLayout = 7
type PendingLookup = { key: string; slots: string[] }
type Cursor = Start & {
  layout: number
  nonce: string
  incremental?: boolean
  diff?: { base: string; count: number; waiting: PendingLookup[] }
}
const chunkSize = 1_000_000
const batchSize = 16

function storeFiles(kv: SyncKvStorage, files: ReviewPatch[]) {
  const data = new TextEncoder().encode(JSON.stringify(files))
  if (data.length > REVIEW_DIFF_BYTES) return undefined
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

function sameFiles(files: ReviewPatch[], saved: ReviewPatch[]) {
  return (
    files.length === saved.length &&
    files.every(({ path, patch, modified }, i) => {
      const file = saved[i]
      return file?.path === path && file.patch === patch && file.modified === modified
    })
  )
}

function initialMetrics(files: ReviewPatch[], reusedTurns = 0): ReviewMetrics {
  return {
    files: files.length,
    lines: files.reduce(
      (total, { patch }) => total + (patch.match(/^(?:L\d+ -|R\d+ \+)/gm)?.length ?? 0),
      0,
    ),
    turns: 0,
    reusedTurns,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
  }
}

export async function reviewStep(
  storage: DurableObjectStorage,
  env: AgentEnv,
  key: ReviewSessionKey,
  input: ReviewStep,
): Promise<ReviewStepResult> {
  const kv = storage.kv
  const cursor = kv.get<Cursor>(reviewCursorKey)
  const stale = input.op !== 'begin' && (!cursor?.nonce || input.nonce !== cursor.nonce)
  function active(metrics?: ReviewMetrics) {
    const session = reviewSession(kv, { ...key, op: 'step', stale, metrics })
    if (!session.active) throw new Error('review_session_inactive')
    return session
  }
  const { head, settings, base: pullBase, metrics: progressMetrics, attempt } = active()
  if (input.op === 'begin') {
    if (cursor) throw new Error('review_already_started')
    if (
      settings &&
      (input.settings.provider !== settings.provider || input.settings.modelId !== settings.modelId)
    )
      throw new Error('review_model_mismatch')
    const nonce = crypto.randomUUID()
    kv.put<Cursor>(reviewCursorKey, {
      ...input,
      layout: replayLayout,
      settings: settings ?? input.settings,
      nonce,
    })
    if (!pullBase) await storage.setAlarm(Date.now() + REVIEW_LEASE_MS)
    return { phase: 'diff', nonce }
  }
  if (!cursor) throw new Error('review_step_stale')
  if (cursor.layout !== replayLayout) {
    clearReviewWork(kv)
    throw new Error('review_replay_incompatible')
  }
  if (!settings) throw new Error('review_model_mismatch')
  function skipOversized(): ReviewStepResult {
    reviewSession(kv, { ...key, op: 'step', skipped: 'review_diff_too_large' })
    return { phase: 'publish' }
  }
  let files: ReviewPatch[]
  let metrics: ReviewMetrics
  if (input.op !== 'results') {
    if (cursor.diff) throw new Error('review_unexpected_diff')
    if (input.op === 'oversized') return skipOversized()
    files = input.files
    cursor.incremental = input.incremental === true
    const saved = kv.get<Cursor & { reusedTurns: number }>(reviewCheckpointKey)
    if (
      saved?.layout === replayLayout &&
      saved.diff?.base === input.base &&
      saved.incremental === cursor.incremental &&
      sameFiles(files, loadFiles(kv, saved.diff.count))
    ) {
      if (saved.reusedTurns > 0) {
        cursor.ci = saved.ci
        cursor.prior = saved.prior
      }
      cursor.diff = { base: input.base, count: saved.diff.count, waiting: [] }
      metrics = initialMetrics(files, saved.reusedTurns)
      kv.delete(reviewCheckpointKey)
    } else {
      if (saved) clearReviewWork(kv)
      const count = storeFiles(kv, files)
      if (count === undefined) return skipOversized()
      cursor.diff = { base: input.base, count, waiting: [] }
      metrics = initialMetrics(files)
    }
    active(metrics)
  } else {
    if (!cursor.diff || input.results.length !== cursor.diff.waiting.length)
      throw new Error('review_result_count')
    files = loadFiles(kv, cursor.diff.count)
    metrics = progressMetrics ?? initialMetrics(files)
    for (const [i, { key, slots }] of cursor.diff.waiting.entries()) {
      const result = input.results[i]
      if (!result) throw new Error('review_result_count')
      if (result.isError) {
        for (const slot of slots) kv.put(slot, result)
      } else kv.put(key, result)
    }
  }
  const { base } = cursor.diff
  cursor.nonce = ''
  kv.put(reviewCursorKey, cursor)

  // Replay each branch's recorded calls, never the model requests or Git reads themselves.
  const pause = new Error('review_needs_input')
  const progress: { phase: 'initial' | 'trace' | 'sweep' } = { phase: 'initial' }
  let skipConsolidation = false
  for (const round of [0, 1]) {
    const offsets = new Map<string, number>()
    const turns = new Map<string, { request: ReviewTurnRequest; lane: string }>()
    const lookups = new Map<string, PendingLookup & { command: ReviewLookup }>()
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
        prior: cursor.prior,
        incremental: cursor.incremental === true,
        skipConsolidation,
        progress: async (phase) => {
          progress.phase = phase
        },
        complete: async (request, lane) => {
          const id = slot(lane, 'turn')
          const answer = kv.get<AssistantMessage>(id)
          if (answer) return answer
          turns.set(id, { request: { ...request, ...cursor.settings }, lane })
          throw pause
        },
        lookup: async (name, args, lane) => {
          const id = slot(lane, 'lookup')
          const previous = kv.get<ReviewLookupResult>(id)
          if (previous) return previous
          const command = { name, args }
          const signature = stableArgsJson(command)
          const entry = lookups.get(signature) ?? { command, key: '', slots: [] }
          entry.slots.push(id)
          lookups.set(signature, entry)
          entry.key = `work:lookup:${await sha256Hex(signature)}`
          const result = kv.get<ReviewLookupResult>(entry.key)
          if (!result) throw pause
          lookups.delete(signature)
          return result
        },
      })
      active()
      reviewSession(kv, { ...key, op: 'publish', findings, metrics })
      return { phase: 'publish', metrics }
    } catch (error) {
      if (error !== pause) {
        active()
        clearReviewWork(kv)
        throw error
      }
    }
    active()
    if (round === 0 && turns.size) {
      const answers = await Promise.allSettled(
        Array.from(turns, async ([id, { request, lane }]) => {
          const sessionKey = `work:${lane}:session`
          let sessionId = kv.get<string>(sessionKey)
          if (!sessionId) {
            sessionId = crypto.randomUUID()
            kv.put(sessionKey, sessionId)
          }
          const dedup = lane === 'duplicates'
          const answer = await reviewTurn(
            env,
            request,
            sessionId,
            settings,
            lane.endsWith(':batch')
              ? 'batch'
              : dedup || cursor.incremental
                ? 'incremental'
                : 'full',
          ).catch((error: unknown) => {
            if (!dedup) throw error
            skipConsolidation = true
          })
          if (!answer) return
          const { usage } = answer
          metrics.turns++
          metrics.inputTokens += usage.input
          metrics.outputTokens += usage.output
          metrics.cacheReadTokens += usage.cacheRead
          metrics.cacheWriteTokens += usage.cacheWrite
          metrics.costUsd += usage.cost.total
          try {
            active(metrics)
          } catch (error) {
            if (
              attempt &&
              error instanceof Error &&
              (error.message === 'review_session_inactive' ||
                error.message === 'review_session_stale')
            )
              await recordInterrupted(env, attempt, metrics)
            throw error
          }
          kv.put(id, answer)
        }),
      )
      active()
      for (const result of answers) {
        if (result.status === 'rejected') {
          if (result.reason instanceof Error && result.reason.message === 'review_turn_invalid')
            clearReviewWork(kv)
          throw result.reason
        }
      }
      continue
    }
    const batch = [...lookups.values()].slice(0, batchSize)
    cursor.nonce = crypto.randomUUID()
    cursor.diff.waiting = batch.map(({ key, slots }) => ({ key, slots }))
    kv.put(reviewCursorKey, cursor)
    return {
      phase: progress.phase,
      nonce: cursor.nonce,
      commands: batch.map(({ command }) => command),
      metrics,
    }
  }
  throw new Error('review_step_incomplete')
}
