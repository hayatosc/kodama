/**
 * Daily reconciliation service of the registry with the objects: push every desired version an
 * object has not applied, finish agents stuck in `provisioning`, finish interrupted pauses, and
 * catch up objects whose copy of their state fell behind the registry, stopping their work when
 * that state stops external calls.
 *
 * @see docs/agents.md — Applying versions
 *
 * @module
 */
import { safeFailure } from '../../lib/errors.ts'
import type { AgentStatus } from '../../protocol.ts'
import { listAgentsForReconcile, listAgentsForReconcileWrap } from '../registry.repository.ts'
import { findSettingJson, upsertSetting } from '../settings.repository.ts'
import { finishProvisioning, pushDesired } from './agents.service.ts'
import type { ManagementCall } from './agents.service.ts'
import { completePause, syncObject } from './lifecycle.service.ts'

const RECONCILE_BATCH = 100

/** How many agents reconciliation pushed to, and how many of those are still behind. */
interface ReconcileResult {
  pushed: number
  behind: number
}

async function readCursor(call: ManagementCall): Promise<string> {
  const raw = await findSettingJson(call.db, 'reconcile_cursor')
  return raw === undefined ? '' : String(JSON.parse(raw))
}

async function writeCursor(call: ManagementCall, agentId: string): Promise<void> {
  await upsertSetting(call.db, 'reconcile_cursor', JSON.stringify(agentId))
}

async function nextBatch(call: ManagementCall, cursor: string) {
  const after = await listAgentsForReconcile(call.db, cursor, RECONCILE_BATCH)
  if (after.length === RECONCILE_BATCH || cursor === '') return after
  const wrapped = await listAgentsForReconcileWrap(call.db, cursor, RECONCILE_BATCH - after.length)
  return [...after, ...wrapped]
}

/** The states whose objects reconciliation catches up when they have not confirmed holding them. */
const SYNCED_STATUSES: readonly AgentStatus[] = ['active', 'paused', 'archived']

/**
 * Push desired versions that are not applied, finish provisioning, finish pauses left in
 * `pausing`, and sync objects that have not confirmed their state. One agent's failure is logged
 * and does not stop the others.
 */
export async function reconcileAgents(
  call: ManagementCall,
  onActivated?: (agentId: string) => Promise<void>,
): Promise<ReconcileResult> {
  const rows = await nextBatch(call, await readCursor(call))
  let behind = 0
  for (const row of rows) {
    try {
      if (row.status === 'pausing') await completePause(call, row.agentId)
      if (row.kind === 'working' && SYNCED_STATUSES.includes(row.status))
        await syncObject(call, row.agentId)
      let after: number
      if (row.status === 'provisioning') {
        const finished = await finishProvisioning(call, row.agentId)
        after = finished.appliedVersion
        if (finished.status === 'active' && onActivated) {
          try {
            await onActivated(row.agentId)
          } catch {
            // Delayed MCP sync is best-effort and never marks an activated agent behind.
          }
        }
      } else {
        after = (await pushDesired(call, row.agentId)).appliedVersion
      }
      if (after < row.currentVersion) behind++
    } catch (error) {
      behind++
      console.error(`Reconciling agent ${row.agentId} failed`, safeFailure(error))
    }
  }
  const last = rows.at(-1)
  if (last !== undefined) await writeCursor(call, last.agentId)
  return { pushed: rows.length, behind }
}
