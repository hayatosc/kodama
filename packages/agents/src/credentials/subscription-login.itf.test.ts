/**
 * Replays Quint's subscription-login traces against the claim SQL.
 *
 * `sent`, `spent`, and the post counters are the finish's memory of the token
 * request. The row stores the holder, the recorded exchange, the post, the
 * seal, and the abandonment. A refused post deletes through the refusal
 * statement. The historical traces are the old SQL, which deletes a spent post
 * and seals an abandoned login; this code refuses both.
 *
 * @module
 */
import { describe, expect, it } from 'vite-plus/test'
import { uuidv7 } from '../lib/uuid.ts'
import historicalTraces from '../testing/itf-traces/subscription-login-historical.json'
import loginTraces from '../testing/itf-traces/subscription-login.json'
import { itfBoolean, itfNumber, readReplayTraces } from '../testing/itf.ts'
import type { ItfStep } from '../testing/itf.ts'
import { management } from '../testing/management.ts'
import {
  abandonSubscriptionLogin,
  claimSubscriptionLogin,
  findSubscriptionLogin,
  keepSubscriptionCredential,
  markSubscriptionCodePosted,
  releaseRefusedSubscriptionLogin,
  releaseSubscriptionLogin,
  startSubscriptionExchange,
} from './subscription-login.repository.ts'
import type { SubscriptionLoginRow } from './subscription-login.repository.ts'

const traces = readReplayTraces(loginTraces)
const historical = readReplayTraces(historicalTraces)

type Memory = { sent: boolean; spent: boolean; posts: number; spentPosts: number }

type Replay = {
  requestId: string
  claimId: string
  clockStale: boolean
  memory: Memory
}

function freshReplay(): Replay {
  return {
    requestId: uuidv7(),
    claimId: '',
    clockStale: false,
    memory: { sent: false, spent: false, posts: 0, spentPosts: 0 },
  }
}

/** Apply one repaired action. A spent release and an abandoned seal are not repaired actions. */
async function replayStep(seed: number, step: ItfStep, replay: Replay): Promise<void> {
  const before = await findSubscriptionLogin(management, replay.requestId)
  if (step.action === 'age') {
    replay.clockStale = true
  } else if (step.action === 'claim') {
    replay.claimId = uuidv7()
    const claimedAt = (before?.claimedAt ?? 1_000_000) + 1
    const held = await claimSubscriptionLogin(management, {
      requestId: replay.requestId,
      claimId: replay.claimId,
      claimedAt,
      staleBefore: before !== undefined && replay.clockStale ? before.claimedAt : 0,
      keepUntil: claimedAt + 86_400_000,
    })
    if (!held) throw new Error(`seed ${seed} claim did not take the row`)
    replay.clockStale = false
  } else if (step.action === 'recordStart') {
    const started = await startSubscriptionExchange(management, {
      requestId: replay.requestId,
      claimId: replay.claimId,
      startedAt: 1_000_000,
    })
    if (!started) throw new Error(`seed ${seed} did not record the exchange`)
  } else if (step.action === 'sendRefused' || step.action === 'sendSpent') {
    const posted = await markSubscriptionCodePosted(management, {
      requestId: replay.requestId,
      claimId: replay.claimId,
      postedAt: 1_000_000,
    })
    if (!posted) throw new Error(`seed ${seed} did not record the post`)
    replay.memory.sent = true
    replay.memory.spent = step.action === 'sendSpent'
    replay.memory.posts += 1
    if (step.action === 'sendSpent') replay.memory.spentPosts += 1
  } else if (step.action === 'releaseUnsent') {
    if (replay.memory.sent && !replay.memory.spent) {
      await releaseRefusedSubscriptionLogin(management, replay.requestId, replay.claimId)
    } else {
      await releaseSubscriptionLogin(management, replay.requestId, replay.claimId)
    }
    replay.memory.sent = false
    replay.memory.spent = false
    replay.clockStale = false
  } else if (step.action === 'abandon') {
    await abandonSubscriptionLogin(management, {
      requestId: replay.requestId,
      claimId: replay.claimId,
      at: 1_000_000,
    })
  } else if (step.action === 'seal') {
    const kept = await keepSubscriptionCredential(management, {
      requestId: replay.requestId,
      claimId: replay.claimId,
      sealedCredential: 'sealed',
    })
    if (!kept) throw new Error(`seed ${seed} did not seal the login`)
  } else if (step.action !== 'init' && step.action !== 'unchanged') {
    throw new Error(`seed ${seed} unknown action ${step.action}`)
  }
}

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
      const replay = freshReplay()
      for (const step of trace.steps) {
        await replayStep(trace.seed, step, replay)
        const row = await findSubscriptionLogin(management, replay.requestId)
        expect(
          observed(row, replay.clockStale, replay.memory),
          `seed ${trace.seed} ${step.action}`,
        ).toEqual(model(step))
      }
    }
  }, 30_000)

  it('refuses the spent release and the abandoned seal the old SQL allowed', async () => {
    const spentReleases: number[] = []
    const abandonedSeals: number[] = []
    for (const trace of historical) {
      const replay = freshReplay()
      for (const step of trace.steps) {
        if (step.action === 'releaseUnsent' && replay.memory.spent) {
          await releaseSubscriptionLogin(management, replay.requestId, replay.claimId)
          const row = await findSubscriptionLogin(management, replay.requestId)
          expect(row, `seed ${trace.seed}`).toMatchObject({ postedAt: 1_000_000 })
          expect(model(step), `seed ${trace.seed}`).toMatchObject({ holder: false, spent: false })
          spentReleases.push(trace.seed)
          break
        }
        if (step.action === 'seal') {
          const before = await findSubscriptionLogin(management, replay.requestId)
          if (before?.abandonedAt != null) {
            const kept = await keepSubscriptionCredential(management, {
              requestId: replay.requestId,
              claimId: replay.claimId,
              sealedCredential: 'sealed',
            })
            expect(kept, `seed ${trace.seed}`).toBe(false)
            expect(
              (await findSubscriptionLogin(management, replay.requestId))?.sealedCredential,
            ).toBeNull()
            expect(model(step), `seed ${trace.seed}`).toMatchObject({
              sealed: true,
              abandoned: true,
            })
            abandonedSeals.push(trace.seed)
            break
          }
        }
        await replayStep(trace.seed, step, replay)
        const row = await findSubscriptionLogin(management, replay.requestId)
        expect(
          observed(row, replay.clockStale, replay.memory),
          `seed ${trace.seed} ${step.action}`,
        ).toEqual(model(step))
      }
    }
    expect(spentReleases.length).toBeGreaterThan(0)
    expect(abandonedSeals.length).toBeGreaterThan(0)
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
