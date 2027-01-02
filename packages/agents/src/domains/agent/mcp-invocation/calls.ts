import * as v from 'valibot'
import type { EntryRecord } from '@earendil-works/pi-durable'
import type { LocalDb } from '../../object-storage/db.ts'
import { delegatedRequest } from '../../../protocol/input-provenance.ts'
import { parseJsonValue } from '../../../shared/reylo.ts'
import { queries } from './queries/index.ts'

const completion = v.object({
  state: v.object({
    status: v.picklist(['terminal', 'completing']),
    outcome: v.object({ status: v.literal('completed') }),
  }),
})

function committedMcpCall(db: LocalDb, callId: string): boolean {
  const task = findPiTaskById(db, Number(callId))
  if (task === undefined) return false
  return v.safeParse(completion, parseJsonValue(task.record)).success
}

export function interruptMcpCalls(db: LocalDb, now = Date.now()) {
  for (const call of listAllMcpCalls(db)) {
    if (call.state !== 'running' && call.state !== 'succeeded') continue
    if (call.state === 'succeeded' && committedMcpCall(db, call.callId)) continue
    finishMcpCall(db, call.callId, 'mcp_outcome_unknown', now)
  }
}

export function mcpRecoveryEpoch(
  db: LocalDb,
  inputs: readonly EntryRecord[] | undefined,
  toolId: string,
  { readOnly, approvalId }: { readOnly: boolean; approvalId?: string },
): string {
  const last = inputs?.at(-1)
  if (last && approvalId) return `approval:${approvalId}:${last.id}`
  if (last && readOnly && inputs?.every(delegatedRequest)) return `peer:${last.id}`
  if (last && inputs?.every((entry) => entry.kind === 'kodama.operator-message'))
    return `operator:${last.id}`
  return findLatestMcpCallRunId(db, toolId) ?? 'no-operator-input'
}

export function beginMcpCall(
  db: LocalDb,
  callId: string,
  runId: string,
  toolId: string,
  now = Date.now(),
) {
  const failed = listMcpCallsByRunAndTool(db, runId, toolId).some(
    (call) => call.state !== 'succeeded' || !committedMcpCall(db, call.callId),
  )
  if (failed) throw new Error('mcp_retry_requires_new_operator_input')
  insertMcpCall(db, { callId, runId, toolId, createdAt: now })
}

export function finishMcpCall(db: LocalDb, callId: string, failure?: string, now = Date.now()) {
  finishMcpCallRow(db, {
    callId,
    state: failure
      ? failure === 'mcp_outcome_unknown' || failure === 'mcp_interrupted'
        ? 'outcome_unknown'
        : 'failed'
      : 'succeeded',
    failure: failure ?? null,
    completedAt: now,
  })
}

export function pruneMcpCalls(db: LocalDb, currentRunId: string, now = Date.now()) {
  const old = listAgedMcpCalls(db, now - 7 * 86_400_000)
  for (const call of old) {
    if (
      (call.runId === currentRunId || call.latestForTool) &&
      (call.state !== 'succeeded' || !committedMcpCall(db, call.callId))
    )
      continue
    deleteMcpCall(db, call.callId)
  }
}

export function findPiTaskById(db: LocalDb, id: number) {
  return queries.getPiTaskById.runSync(db.sql, { id }) ?? undefined
}

export function listAllMcpCalls(db: LocalDb) {
  return queries.listAllMcpCalls.runSync(db.sql)
}

export function findLatestMcpCallRunId(db: LocalDb, toolId: string): string | undefined {
  return queries.getLatestMcpCallRunId.runSync(db.sql, { toolId })?.runId ?? undefined
}

export function listMcpCallsByRunAndTool(db: LocalDb, runId: string, toolId: string) {
  return queries.listMcpCallsByRunAndTool.runSync(db.sql, { runId, toolId })
}

export function insertMcpCall(
  db: LocalDb,
  params: { callId: string; runId: string; toolId: string; createdAt: number },
): void {
  queries.insertMcpCall.runSync(db.sql, params)
}

export function finishMcpCallRow(
  db: LocalDb,
  params: { callId: string; state: string; failure: string | null; completedAt: number },
): void {
  queries.updateFinishMcpCall.runSync(db.sql, params)
}

export function listAgedMcpCalls(db: LocalDb, before: number) {
  return queries.listAgedMcpCalls.runSync(db.sql, { before })
}

export function deleteMcpCall(db: LocalDb, callId: string): void {
  queries.deleteMcpCall.runSync(db.sql, { callId })
}
