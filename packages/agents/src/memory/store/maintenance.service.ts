/**
 * Bounded D1 maintenance service used by daily consolidation.
 *
 * @see docs/memory.md — Consolidate
 *
 * @module
 */
import { parseScope } from './db.ts'
import type { MemoryDb } from './db.ts'
import {
  changedScopes,
  CONSOLIDATION_RECORD_LIMIT,
  consolidationRecords,
  forgetOldClaims,
  forgetOldLedger,
  listOverridesOfRequired,
  recordSizes,
  resegmentRecords,
  SCOPES_PER_DAY,
} from './maintenance.repository.ts'
import { planInvalidate } from './record-plans.ts'
import { sharedSourceChanged, sharedSourceFence } from './records.repository.ts'
import { applyPlan } from './records.service.ts'

export {
  changedScopes,
  CONSOLIDATION_RECORD_LIMIT,
  consolidationRecords,
  forgetOldClaims,
  forgetOldLedger,
  recordSizes,
  resegmentRecords,
  SCOPES_PER_DAY,
}

/**
 * Mark invalid each agent record that overrides a required shared record.
 *
 * @remarks
 * Such a record is never loaded, because a required record wins. Each change is an operation with
 * its ledger row.
 *
 * @returns How many were marked in this call, at most 500.
 */
export async function invalidateOverridesOfRequired(
  db: MemoryDb,
  runId: string,
  now: number,
): Promise<number> {
  const rows = await listOverridesOfRequired(db)
  let invalidated = 0
  for (const row of rows) {
    const context = {
      opId: `required:${row.id}@${row.revision}`,
      jobId: runId,
      runId,
      actor: 'consolidation',
      now,
    }
    try {
      const result = await applyPlan(db, context, async () => {
        const plan = await planInvalidate(db, context, {
          type: 'invalidate',
          id: row.id,
          revision: row.revision,
          reason: 'overrides a required shared record',
          evidence: {
            scope: parseScope(row.scope),
            sourceAgentId: row.sourceAgentId,
            origin: 'consolidation',
          },
        })
        if (plan.result.status === 'applied') {
          plan.statements.unshift(
            sharedSourceFence(db, [
              { id: row.sharedId, scope: parseScope(row.sharedScope), required: true },
            ]),
          )
        }
        return plan
      })
      if (result.status === 'applied' && !result.replayed) invalidated++
    } catch (error) {
      if (!sharedSourceChanged(error)) throw error
    }
  }
  return invalidated
}
