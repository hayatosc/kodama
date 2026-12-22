import { runBatch } from '../../lib/reylo.ts'
import type { AgentStatus, AgentSummary } from '../../protocol.ts'
import type { AgentRow } from '../db.ts'
import { replaceDeletedMainAgentStatement } from '../settings.repository.ts'
import { canMove } from '../lifecycle-rules.ts'
import type { HeldStatus } from '../lifecycle-rules.ts'
import { deleteAgentStatement, markObjectStopped } from '../purge.repository.ts'
import {
  confirmObjectStatus,
  lifecycleAuditStatement,
  updateStatusStatement,
} from '../registry.repository.ts'
import { agentRow, summaryOf } from '../registry.service.ts'
import type { ManagementCall } from './agents.service.ts'

type LifecycleAction = 'pause' | 'pause.complete' | 'resume' | 'archive' | 'restore' | 'delete'

function conflict(row: AgentRow, action: LifecycleAction): Error {
  return new Error(`lifecycle_conflict: cannot ${action} ${row.agentId} while it is ${row.status}`)
}

async function workingRow(call: ManagementCall, agentId: string): Promise<AgentRow> {
  const row = await agentRow(call.db, agentId)
  if (row.kind !== 'working') throw new TypeError(`Unknown agent: ${agentId}`)
  return row
}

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
  if (!from.includes(after.status)) throw conflict(after, action)
  return move(call, agentId, from, to, action, done)
}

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

async function confirm(call: ManagementCall, agentId: string, held: HeldStatus): Promise<AgentRow> {
  await confirmObjectStatus(call.db, agentId, held)
  return workingRow(call, agentId)
}

async function stopObject(call: ManagementCall, row: AgentRow): Promise<AgentRow> {
  return confirm(call, row.agentId, await call.env.AGENTS.getByName(row.objectName).stop())
}

export async function syncObject(call: ManagementCall, agentId: string): Promise<AgentRow> {
  return stopObject(call, await workingRow(call, agentId))
}

export async function completePause(call: ManagementCall, agentId: string): Promise<AgentRow> {
  const row = await workingRow(call, agentId)
  if (row.status !== 'pausing') return syncObject(call, agentId)
  await stopObject(call, row)
  if (!(await moveFrom(call, row, 'paused', 'pause.complete'))) {
    const after = await workingRow(call, agentId)
    if (after.status === 'pausing') return completePause(call, agentId)
  }
  return syncObject(call, agentId)
}

export async function pauseAgent(call: ManagementCall, agentId: string): Promise<AgentSummary> {
  const row = await workingRow(call, agentId)
  if (row.status === 'paused') return summaryOf(await syncObject(call, agentId))
  await move(call, agentId, ['active', 'pausing'], 'pausing', 'pause', ['pausing', 'paused'])
  return summaryOf(await completePause(call, agentId))
}

export async function resumeAgent(call: ManagementCall, agentId: string): Promise<AgentSummary> {
  await move(call, agentId, ['paused', 'pausing'], 'active', 'resume')
  return summaryOf(await syncObject(call, agentId))
}

export async function archiveAgent(call: ManagementCall, agentId: string): Promise<AgentSummary> {
  const row = await move(call, agentId, ['active', 'paused'], 'archived', 'archive')
  return summaryOf(await stopObject(call, row))
}

export async function restoreAgent(call: ManagementCall, agentId: string): Promise<AgentSummary> {
  await move(call, agentId, ['archived'], 'active', 'restore')
  return summaryOf(await syncObject(call, agentId))
}

export const PURGE_GRACE_MS = 7 * 24 * 60 * 60_000

export async function deleteAgent(call: ManagementCall, agentId: string): Promise<AgentSummary> {
  const row = await workingRow(call, agentId)
  if (row.status === 'deleted') return summaryOf(row)
  if (row.status !== 'deleting') {
    if (!canMove(row.status, 'deleting')) throw conflict(row, 'delete')
    const at = Math.max(call.now, row.updatedAt + 1)
    const purgeAfter = at + PURGE_GRACE_MS
    await runBatch(call.db, [
      deleteAgentStatement(call.db, {
        agentId,
        expected: row.status,
        expectedAt: row.updatedAt,
        purgeAfter,
        updatedAt: at,
      }),
      replaceDeletedMainAgentStatement(call.db, agentId),
      lifecycleAuditStatement(call.db, {
        opId: `agent.delete:${agentId}`,
        at,
        source: call.source,
        action: 'agent.delete',
        agentId,
        expected: 'deleting',
        expectedAt: at,
        detailJson: JSON.stringify({ from: row.status, to: 'deleting', purgeAfter }),
      }),
    ])
    const after = await workingRow(call, agentId)
    if (after.status !== 'deleting') {
      if (after.status === row.status && after.updatedAt === row.updatedAt)
        throw new Error(
          `lifecycle_conflict: cannot delete ${agentId}: it is the last working agent`,
        )
      return deleteAgent(call, agentId)
    }
    return summaryOf(await stopDeleting(call, after))
  }
  return summaryOf(await stopDeleting(call, row))
}

export async function stopDeleting(call: ManagementCall, row: AgentRow): Promise<AgentRow> {
  if (row.purgeState === 'object' || row.purgeState === 'done') return row
  await stopObject(call, row)
  await markObjectStopped(call.db, row.agentId, call.now)
  return row
}
