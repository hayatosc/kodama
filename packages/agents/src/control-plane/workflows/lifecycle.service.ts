/**
 * Lifecycle moves of working agents: pause, resume, archive, restore, and delete. The registry's
 * `status` is the source; each move writes it with its audit row in one batch, then has the object
 * take it from the registry, which takes effect at the object's next external call. The purge that
 * follows a delete is `purge.service.ts`.
 *
 * @see docs/agents.md — Lifecycle
 *
 * @module
 */
import { runBatch } from '../../lib/reylo.ts'
import type { AgentStatus, AgentSummary } from '../../protocol.ts'
import type { AgentRow } from '../db.ts'
import { canMove } from '../lifecycle.ts'
import type { HeldStatus } from '../lifecycle.ts'
import { deleteAgentStatement, markObjectStopped } from '../purge.repository.ts'
import {
  confirmObjectStatus,
  lifecycleAuditStatement,
  updateStatusStatement,
} from '../registry.repository.ts'
import { agentRow, summaryOf } from '../registry.service.ts'
import type { ManagementCall } from './agents.service.ts'

/** A lifecycle action as it appears in the audit log, `agent.<action>`. */
type LifecycleAction = 'pause' | 'pause.complete' | 'resume' | 'archive' | 'restore' | 'delete'

function conflict(row: AgentRow, action: LifecycleAction): Error {
  return new Error(`lifecycle_conflict: cannot ${action} ${row.agentId} while it is ${row.status}`)
}

/**
 * The registry row of a working agent; dedicated agents have no lifecycle moves.
 *
 * @throws {@link TypeError} When the registry has no working agent with this ID.
 */
async function workingRow(call: ManagementCall, agentId: string): Promise<AgentRow> {
  const row = await agentRow(call.db, agentId)
  if (row.kind !== 'working') throw new TypeError(`Unknown agent: ${agentId}`)
  return row
}

/**
 * Move the registry row from its current state to `to` with an audit row, when the current state
 * is one of `from`. A row already in `to`, or in a state of `done` that the move leads to, is
 * returned unchanged, so a repeated or concurrent call for the same outcome is harmless.
 *
 * @throws {@link Error} Starting `lifecycle_conflict:`, when the agent is in another state.
 */
async function move(
  call: ManagementCall,
  agentId: string,
  from: readonly AgentStatus[],
  to: AgentStatus,
  action: LifecycleAction,
  done: readonly AgentStatus[] = [to],
): Promise<AgentRow> {
  const row = await workingRow(call, agentId)
  if (done.includes(row.status)) return row
  if (!from.includes(row.status) || !canMove(row.status, to)) throw conflict(row, action)
  if (await moveFrom(call, row, to, action)) return workingRow(call, agentId)
  const after = await workingRow(call, agentId)
  if (done.includes(after.status)) return after
  // Another move landed first: decide again from the state it left.
  if (!from.includes(after.status)) throw conflict(after, action)
  return move(call, agentId, from, to, action, done)
}

/**
 * Move `row` to `to` with an audit row, only while the registry still holds that row version.
 *
 * @returns Whether the move landed.
 */
async function moveFrom(
  call: ManagementCall,
  row: AgentRow,
  to: AgentStatus,
  action: LifecycleAction,
): Promise<boolean> {
  const { agentId } = row
  const at = Math.max(call.now, row.updatedAt + 1)
  const [, update] = await runBatch(call.db, [
    lifecycleAuditStatement(call.db, {
      // Named by the row version it moves from, so racing moves from one version audit it once.
      opId: `agent.${action}:${agentId}:${row.updatedAt}`,
      at,
      source: call.source,
      action: `agent.${action}`,
      agentId,
      expected: row.status,
      expectedAt: row.updatedAt,
      detailJson: JSON.stringify({ from: row.status, to }),
    }),
    updateStatusStatement(call.db, {
      agentId,
      expected: row.status,
      expectedAt: row.updatedAt,
      status: to,
      updatedAt: at,
    }),
  ])
  return (update?.meta.changes ?? 0) > 0
}

/** Record the state the object took, so reconciliation syncs it again only when it fell behind. */
async function confirm(call: ManagementCall, agentId: string, held: HeldStatus): Promise<AgentRow> {
  await confirmObjectStatus(call.db, agentId, held)
  return workingRow(call, agentId)
}

/**
 * Have the object take the registry's current state, stopping its current run and withdrawing
 * queued input when that state stops external calls. The object reads the state itself, one sync
 * at a time, so a sync that arrives after a later move still leaves the later state, and a state
 * is confirmed only once the object has stopped what it requires stopped, whichever move's sync
 * delivered it.
 */
async function stopObject(call: ManagementCall, row: AgentRow): Promise<AgentRow> {
  return confirm(call, row.agentId, await call.env.AGENTS.getByName(row.objectName).stop())
}

/**
 * {@link stopObject} for the agent's current row.
 *
 * @returns The registry row after the sync.
 */
export async function syncObject(call: ManagementCall, agentId: string): Promise<AgentRow> {
  return stopObject(call, await workingRow(call, agentId))
}

/**
 * Finish a pause the registry already holds as `pausing`: stop the object, then mark it paused.
 * Only the `pausing` row version the stop followed is marked: a resume and a new pause during the
 * stop leave work the stop never saw, so that pause is stopped again before it completes.
 */
export async function completePause(call: ManagementCall, agentId: string): Promise<AgentRow> {
  const row = await workingRow(call, agentId)
  if (row.status !== 'pausing') return syncObject(call, agentId)
  await stopObject(call, row)
  if (!(await moveFrom(call, row, 'paused', 'pause.complete'))) {
    const after = await workingRow(call, agentId)
    if (after.status === 'pausing') return completePause(call, agentId)
    // A resume during the stop wins; the object takes whatever the registry now holds.
  }
  return syncObject(call, agentId)
}

/**
 * Pause an active agent: it refuses new input at once, stops its current work before its next
 * model request or tool call, and stays paused across restarts until it is resumed.
 *
 * @throws {@link TypeError} When the agent is unknown or dedicated.
 * @throws {@link Error} Starting `lifecycle_conflict:`, when the agent is archived or being deleted.
 */
export async function pauseAgent(call: ManagementCall, agentId: string): Promise<AgentSummary> {
  const row = await workingRow(call, agentId)
  if (row.status === 'paused') return summaryOf(await syncObject(call, agentId))
  // Another pause can complete between that read and the move.
  await move(call, agentId, ['active', 'pausing'], 'pausing', 'pause', ['pausing', 'paused'])
  return summaryOf(await completePause(call, agentId))
}

/**
 * Resume a paused (or pausing) agent; it accepts input again from its next call.
 *
 * @throws {@link Error} Starting `lifecycle_conflict:`, when the agent is not paused.
 */
export async function resumeAgent(call: ManagementCall, agentId: string): Promise<AgentSummary> {
  await move(call, agentId, ['paused', 'pausing'], 'active', 'resume')
  return summaryOf(await syncObject(call, agentId))
}

/**
 * Archive an active or paused agent: execution stops as with a pause, and its history, memory,
 * configuration, and usage stay readable. Nothing can be sent to it until it is restored.
 *
 * @throws {@link Error} Starting `lifecycle_conflict:`, when the agent is pausing or being deleted.
 */
export async function archiveAgent(call: ManagementCall, agentId: string): Promise<AgentSummary> {
  const row = await move(call, agentId, ['active', 'paused'], 'archived', 'archive')
  return summaryOf(await stopObject(call, row))
}

/**
 * Restore an archived agent to `active`.
 *
 * @throws {@link Error} Starting `lifecycle_conflict:`, when the agent is not archived.
 */
export async function restoreAgent(call: ManagementCall, agentId: string): Promise<AgentSummary> {
  await move(call, agentId, ['archived'], 'active', 'restore')
  return summaryOf(await syncObject(call, agentId))
}

/** How long a deleted agent's data is kept before the purge removes it. */
export const PURGE_GRACE_MS = 7 * 24 * 60 * 60_000

/**
 * Delete an agent. It moves to `deleting` at once: from then on chat, reservations, inbox events,
 * messages from other agents, memory jobs, and model requests with its credentials are refused.
 * After {@link PURGE_GRACE_MS} the daily purge removes its data and leaves a `deleted` row. A
 * repeated call returns the row as it is.
 *
 * @throws {@link TypeError} When the agent is unknown or dedicated.
 * @throws {@link Error} Starting `lifecycle_conflict:`, while the agent is pausing, or when it is
 *   the last working agent that is not being deleted.
 */
export async function deleteAgent(call: ManagementCall, agentId: string): Promise<AgentSummary> {
  const row = await workingRow(call, agentId)
  if (row.status === 'deleted') return summaryOf(row)
  if (row.status !== 'deleting') {
    if (!canMove(row.status, 'deleting')) throw conflict(row, 'delete')
    const at = Math.max(call.now, row.updatedAt + 1)
    const purgeAfter = at + PURGE_GRACE_MS
    await runBatch(call.db, [
      lifecycleAuditStatement(call.db, {
        opId: `agent.delete:${agentId}`,
        at,
        source: call.source,
        action: 'agent.delete',
        agentId,
        expected: row.status,
        expectedAt: row.updatedAt,
        detailJson: JSON.stringify({ from: row.status, to: 'deleting', purgeAfter }),
      }),
      deleteAgentStatement(call.db, {
        agentId,
        expected: row.status,
        expectedAt: row.updatedAt,
        purgeAfter,
        updatedAt: at,
      }),
    ])
    const after = await workingRow(call, agentId)
    if (after.status !== 'deleting') {
      if (after.status === row.status && after.updatedAt === row.updatedAt)
        throw new Error(
          `lifecycle_conflict: cannot delete ${agentId}: it is the last working agent, and only a working agent can create others`,
        )
      // Another move landed first: decide again from the state it left.
      return deleteAgent(call, agentId)
    }
    return summaryOf(await stopDeleting(call, after))
  }
  return summaryOf(await stopDeleting(call, row))
}

/**
 * Stop a deleting agent's object, unless the purge has reached the object already. A stop that
 * fails is retried by the daily purge until the object confirms it.
 */
export async function stopDeleting(call: ManagementCall, row: AgentRow): Promise<AgentRow> {
  if (row.purgeState === 'object' || row.purgeState === 'done') return row
  await stopObject(call, row)
  await markObjectStopped(call.db, row.agentId, call.now)
  return row
}
