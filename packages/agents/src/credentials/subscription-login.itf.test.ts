/**
 * Replays Quint's subscription-login traces against the claim SQL.
 *
 * `sent`, `spent`, and the post counters are the finish's memory of the token
 * request. The row stores the holder, the recorded exchange, the seal, and
 * the abandonment.
 *
 * @module
 */
import { describe, expect, it } from 'vite-plus/test'
import { uuidv7 } from '../lib/uuid.ts'
import loginTraces from '../testing/itf-traces/subscription-login.json'
import { itfBoolean, itfNumber, readReplayTraces } from '../testing/itf.ts'
import type { ItfStep } from '../testing/itf.ts'
import { management } from '../testing/management.ts'
import {
  abandonSubscriptionLogin,
  claimSubscriptionLogin,
  findSubscriptionLogin,
  keepSubscriptionCredential,
  releaseSubscriptionLogin,
  startSubscriptionExchange,
} from './subscription-login.repository.ts'
import type { SubscriptionLoginRow } from './subscription-login.repository.ts'

const traces = readReplayTraces(loginTraces)

function model(step: ItfStep) {
  return {
    holder: itfBoolean(step, 'holder'),
    stale: itfBoolean(step, 'stale'),
    recorded: itfBoolean(step, 'recorded'),
    sent: itfBoolean(step, 'sent'),
    spent: itfBoolean(step, 'spent'),
    sealed: itfBoolean(step, 'sealed'),
    abandoned: itfBoolean(step, 'abandoned'),
    posts: itfNumber(step, 'posts'),
    spentPosts: itfNumber(step, 'spentPosts'),
  }
}

describe('subscription login ITF replay', () => {
  it('matches the login row after every step', async () => {
    for (const trace of traces) {
      const requestId = uuidv7()
      let claimId = ''
      let clockStale = false
      const memory = { sent: false, spent: false, posts: 0, spentPosts: 0 }
      for (const step of trace.steps) {
        const before = await findSubscriptionLogin(management, requestId)
        if (step.action === 'age') {
          clockStale = true
        } else if (step.action === 'claim') {
          claimId = uuidv7()
          const claimedAt = (before?.claimedAt ?? 1_000_000) + 1
          const held = await claimSubscriptionLogin(management, {
            requestId,
            claimId,
            claimedAt,
            staleBefore: before !== undefined && clockStale ? before.claimedAt : 0,
            keepUntil: claimedAt + 86_400_000,
          })
          if (!held) throw new Error(`seed ${trace.seed} claim did not take the row`)
          clockStale = false
        } else if (step.action === 'recordStart') {
          const started = await startSubscriptionExchange(management, {
            requestId,
            claimId,
            startedAt: 1_000_000,
          })
          if (!started) throw new Error(`seed ${trace.seed} did not record the exchange`)
        } else if (step.action === 'sendRefused') {
          memory.sent = true
          memory.spent = false
          memory.posts += 1
        } else if (step.action === 'sendSpent') {
          memory.sent = true
          memory.spent = true
          memory.posts += 1
          memory.spentPosts += 1
        } else if (step.action === 'releaseUnsent') {
          await releaseSubscriptionLogin(management, requestId, claimId)
          memory.sent = false
          memory.spent = false
          clockStale = false
        } else if (step.action === 'abandon') {
          await abandonSubscriptionLogin(management, { requestId, claimId, at: 1_000_000 })
        } else if (step.action === 'seal') {
          const kept = await keepSubscriptionCredential(management, {
            requestId,
            claimId,
            sealedCredential: 'sealed',
          })
          if (!kept) throw new Error(`seed ${trace.seed} did not seal the login`)
        } else if (step.action !== 'init' && step.action !== 'unchanged') {
          throw new Error(`seed ${trace.seed} unknown action ${step.action}`)
        }
        const row = await findSubscriptionLogin(management, requestId)
        expect(observed(row, clockStale, memory), `seed ${trace.seed} ${step.action}`).toEqual(
          model(step),
        )
      }
    }
  }, 30_000)
})

function observed(
  row: SubscriptionLoginRow | undefined,
  clockStale: boolean,
  memory: { sent: boolean; spent: boolean; posts: number; spentPosts: number },
) {
  const recorded = row?.exchangeStartedAt != null
  return {
    holder: row !== undefined,
    stale: row !== undefined && !recorded && row.sealedCredential === null && clockStale,
    recorded,
    sent: memory.sent,
    spent: memory.spent,
    sealed: row?.sealedCredential != null,
    abandoned: row?.abandonedAt != null,
    posts: memory.posts,
    spentPosts: memory.spentPosts,
  }
}
