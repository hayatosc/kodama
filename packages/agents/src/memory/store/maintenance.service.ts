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
  advanceConsolidationCutoff,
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
  advanceConsolidationCutoff,
  changedScopes,
  CONSOLIDATION_RECORD_LIMIT,
  consolidationRecords,
  forgetOldClaims,
  forgetOldLedger,
  recordSizes,
  resegmentRecords,
  SCOPES_PER_DAY,
}

/** A candidate, not evidence that the shared space is currently readable. */
export type RequiredOverride = Awaited<ReturnType<typeof listOverridesOfRequired>>[number]

/** Visit one bounded page, advancing even past unavailable owners and unsubscribed spaces. */
export async function visitRequiredOverrides(
  db: MemoryDb,
  after: string,
  visit: (row: RequiredOverride) => Promise<void>,
  limit = 25,
): Promise<string> {
  const rows = await listOverridesOfRequired(db, after, limit)
  for (const row of rows) await visit(row)
  return rows.length === limit ? (rows.at(-1)?.id ?? '') : ''
}

/** Commit only under the owner's applied configuration lock; D1 also fences the shared target. */
export async function invalidateRequiredOverride(
  db: MemoryDb,
  row: RequiredOverride,
  runId: string,
  now: number,
): Promise<void> {
  const context = {
    opId: `required:${row.id}@${row.revision}`,
    jobId: runId,
    runId,
    actor: 'consolidation',
    now,
  }
  try {
    await applyPlan(db, context, async () => {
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
  } catch (error) {
    if (!sharedSourceChanged(error)) throw error
  }
}
