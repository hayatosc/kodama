import type { EntryRecord } from '@earendil-works/pi-durable'
import * as v from 'valibot'
import type { LocalDb } from '../../agent/local-db/local.ts'
import { delegatedRequest } from '../../agent/runtime/inputs.ts'
import { parseJsonValue } from '../../lib/reylo.ts'
import {
  deleteMcpCall,
  findLatestMcpCallRunId,
  findPiTaskById,
  finishMcpCallRow,
  insertMcpCall,
  listAgedMcpCalls,
  listAllMcpCalls,
  listMcpCallsByRunAndTool,
} from './calls.repository.ts'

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
  { readOnly, exactApproval }: { readOnly: boolean; exactApproval: boolean },
): string {
  const last = inputs?.at(-1)
  if (last && (readOnly || exactApproval) && inputs?.every(delegatedRequest))
    return `peer:${last.id}`
  if (last && inputs?.every((entry) => entry.kind === 'kodama.operator-message'))
    return `operator:${last.id}`
  // An exact approval can reset the fence even for scheduled or mixed original inputs.
  if (last && exactApproval) return `approval:${last.id}`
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
