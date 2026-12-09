/**
 * Replays Quint's alarm-claim traces against Durable Object storage.
 *
 * A retry writes a new claim and leaves a pending deadline that was registered
 * during the previous attempt. A stale acknowledgement names the old claim.
 *
 * @module
 */
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import alarmTraces from '../../testing/itf-traces/alarm.json'
import { itfBoolean, itfNumber, itfString, readReplayTraces } from '../../testing/itf.ts'
import type { ItfStep } from '../../testing/itf.ts'
import { acknowledgeAlarm, alarmAt, claimDueAlarms, setAlarm } from './alarms.ts'
import type { AlarmClaim } from './alarms.ts'

const traces = readReplayTraces(alarmTraces)
const PENDING = 'kodama:alarm:extract'
const CLAIM = 'kodama:alarm-claim:extract'
const AHEAD = 120_000

function model(step: ItfStep) {
  return {
    pending: itfString(step, 'pending'),
    claim: itfString(step, 'claim'),
    survivor: itfBoolean(step, 'survivor'),
    protected: itfBoolean(step, 'protected'),
    epoch: itfNumber(step, 'epoch'),
  }
}

describe('alarm claim ITF replay', () => {
  it('matches storage after every step', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
      const storage = state.storage
      for (const trace of traces) {
        let now = 1_700_000_000_000
        let survivor = false
        let epoch = 0
        let current: AlarmClaim | undefined
        let stale: AlarmClaim | undefined
        await storage.delete(PENDING)
        await storage.delete(CLAIM)
        for (const step of trace.steps) {
          if (step.action === 'schedule') {
            survivor = (await storage.get<AlarmClaim>(CLAIM)) !== undefined
            await setAlarm(storage, 'extract', now + AHEAD)
          } else if (step.action === 'elapse') {
            const at = alarmAt(storage, 'extract')
            if (at === undefined) throw new Error(`seed ${trace.seed} elapse has no deadline`)
            now = at
          } else if (step.action === 'claimFresh' || step.action === 'claimRetry') {
            const previous = await storage.get<AlarmClaim>(CLAIM)
            if (step.action === 'claimRetry' && previous !== undefined && now < previous.retryAt)
              now = previous.retryAt
            const taken = await claimDueAlarms(storage, now)
            const next = taken.find((claim) => claim.purpose === 'extract')
            if (next === undefined)
              throw new Error(`seed ${trace.seed} ${step.action} took nothing`)
            if (step.action === 'claimRetry') stale = previous
            else stale = undefined
            current = next
            epoch += 1
          } else if (step.action === 'ack') {
            if (current === undefined) throw new Error(`seed ${trace.seed} ack has no claim`)
            await acknowledgeAlarm(storage, current)
            current = undefined
          } else if (step.action === 'ackStale') {
            if (stale === undefined) throw new Error(`seed ${trace.seed} stale ack has no claim`)
            await acknowledgeAlarm(storage, stale)
          } else if (step.action !== 'init' && step.action !== 'unchanged') {
            throw new Error(`seed ${trace.seed} unknown action ${step.action}`)
          }
          const at = alarmAt(storage, 'extract')
          const held = (await storage.get<AlarmClaim>(CLAIM)) !== undefined
          expect(
            {
              pending: at === undefined ? 'none' : at <= now ? 'due' : 'later',
              claim: held ? 'held' : 'none',
              survivor,
              protected: stale !== undefined && current !== undefined && stale.id !== current.id,
              epoch,
            },
            `seed ${trace.seed} ${step.action}`,
          ).toEqual(model(step))
        }
      }
    })
  }, 30_000)
})
