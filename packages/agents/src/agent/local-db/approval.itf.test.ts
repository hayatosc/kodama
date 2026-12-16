/**
 * Replays Quint's deferred-approval traces against the local SQLite row.
 *
 * Expire rewrites only a pending row. Consume matches an approved row that is
 * still inside its deadline, through `consumeApprovedCall`.
 *
 * @module
 */
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import approvalTraces from '../../testing/itf-traces/approval.json'
import { itfBoolean, itfNumber, itfString, readReplayTraces } from '../../testing/itf.ts'
import type { ItfStep } from '../../testing/itf.ts'
import {
  consumeApprovedCall,
  createDeferredCall,
  decideDeferredCall,
  expireDeferredCalls,
  pendingApprovalPage,
} from './deferred.repository.ts'
import { openLocalDb } from './local.ts'
import type { LocalDb } from './local.ts'

const traces = readReplayTraces(approvalTraces)

function model(step: ItfStep) {
  return {
    phase: itfString(step, 'phase'),
    fresh: itfBoolean(step, 'fresh'),
    granted: itfBoolean(step, 'granted'),
    consumes: itfNumber(step, 'consumes'),
  }
}

function stored(db: LocalDb, sourceTask: string): { state: string; expiresAt: number } | undefined {
  const rows = db.sql
    .exec(
      'SELECT state, expires_at AS expiresAt FROM kodama_deferred_calls WHERE source_task = ?',
      sourceTask,
    )
    .toArray()
  const row = rows[0]
  if (row === undefined) return undefined
  if (typeof row.state !== 'string' || typeof row.expiresAt !== 'number')
    throw new TypeError('Unexpected deferred row')
  return { state: row.state, expiresAt: row.expiresAt }
}

describe('deferred approval ITF replay', () => {
  it('matches the deferred-call row after every step', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
      const db = await openLocalDb(state.storage)
      for (const trace of traces) {
        const sourceTask = `replay-${trace.seed}`
        const argumentsJson = JSON.stringify({ seed: trace.seed })
        let clock = 1_700_000_000_000
        for (const step of trace.steps) {
          if (step.action === 'defer') {
            createDeferredCall(
              db,
              {
                toolName: 'replay',
                argumentsJson,
                reason: 'replay',
                sourceTask,
              },
              clock,
            )
          } else if (step.action === 'age') {
            const row = stored(db, sourceTask)
            if (row === undefined) throw new Error(`seed ${trace.seed} age has no row`)
            clock = row.expiresAt
          } else if (step.action === 'approve' || step.action === 'deny') {
            const row = stored(db, sourceTask)
            if (row === undefined) throw new Error(`seed ${trace.seed} decide has no row`)
            decideDeferredCall(
              db,
              rowId(db, sourceTask),
              step.action === 'approve' ? 'approve' : 'deny',
              undefined,
              clock,
            )
          } else if (step.action === 'expire') {
            const expired = expireDeferredCalls(db, clock)
            if (expired < 1) throw new Error(`seed ${trace.seed} expire changed nothing`)
          } else if (step.action === 'consume') {
            const consumed = consumeApprovedCall(db, 'replay', argumentsJson, clock)
            if (consumed === undefined) throw new Error(`seed ${trace.seed} consume missed`)
          } else if (step.action !== 'init' && step.action !== 'unchanged') {
            throw new Error(`seed ${trace.seed} unknown action ${step.action}`)
          }
          const row = stored(db, sourceTask)
          expect(observed(row, clock), `seed ${trace.seed} ${step.action}`).toEqual(model(step))
        }
        db.sql.exec('DELETE FROM kodama_deferred_calls')
      }
    })
  }, 30_000)

  it('pendingApprovalPage settles overdue rows durably', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
      const db = await openLocalDb(state.storage)
      const created = createDeferredCall(
        db,
        {
          toolName: 'tool',
          argumentsJson: '{}',
          reason: 'test',
          sourceTask: 'pending-page-expiry',
        },
        1_700_000_000_000,
      )
      const overdue = created.expiresAt + 1
      expect(pendingApprovalPage(db, overdue, '', 10).calls).toEqual([])
      expect(stored(db, 'pending-page-expiry')?.state).toBe('expired')
      // A clock moved back does not resurrect the settled row.
      expect(pendingApprovalPage(db, 1_700_000_000_000, '', 10).calls).toEqual([])
      db.sql.exec('DELETE FROM kodama_deferred_calls')
    })
  })
})

function rowId(db: LocalDb, sourceTask: string): string {
  const rows = db.sql
    .exec(
      'SELECT approval_id AS approvalId FROM kodama_deferred_calls WHERE source_task = ?',
      sourceTask,
    )
    .toArray()
  const row = rows[0]
  if (row === undefined || typeof row.approvalId !== 'string')
    throw new TypeError('Missing deferred call')
  return row.approvalId
}

function observed(row: { state: string; expiresAt: number } | undefined, clock: number) {
  const phase = row?.state ?? 'idle'
  return {
    phase,
    fresh: row === undefined ? true : clock < row.expiresAt,
    granted: phase === 'approved' || phase === 'consumed',
    consumes: phase === 'consumed' ? 1 : 0,
  }
}
