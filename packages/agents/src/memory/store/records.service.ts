import { errorText } from '../../lib/errors.ts'
import { runBatch } from '../../lib/reylo.ts'
import { insertWorkspaceMemoryRequestStatement } from './records.repository.ts'
import type { MemoryDb, RecordKind, RecordOrigin, Scope } from './db.ts'
import { planCheckpoint, planDecline } from './progress-plans.ts'
import { planInvalidate, planMove, planSupersede, planWrite } from './record-plans.ts'
import {
  appliedResult,
  conflict,
  insertOp,
  recordLedger,
  taskWriteConflict,
} from './statements.repository.ts'
import type { OperationContext, OperationResult, Plan } from './statements.repository.ts'

export interface NewRecord {
  scope: Scope
  kind: RecordKind
  content: string
  origin: RecordOrigin
  sourceKind?: 'agent' | 'workspace' | 'memory'
  sourceAgentId: string
  sourceMeta?: string
  operatorEdit?: boolean
  sourceEntries?: { from: number; to: number }
  importance?: number
  overrides?: string
  required?: boolean
  observedAt: number
}

export type RecordEvidence = Pick<
  NewRecord,
  'scope' | 'origin' | 'sourceKind' | 'sourceAgentId' | 'sourceMeta' | 'sourceEntries'
> & { operatorEdit?: boolean }

export type Operation =
  | { type: 'write'; record: NewRecord }
  | { type: 'supersede'; oldId: string; oldRevision: number; record: NewRecord }
  | {
      type: 'invalidate'
      id: string
      revision: number
      reason: string
      evidence: RecordEvidence
    }
  | { type: 'decline'; candidate: string; reason: string }
  | {
      type: 'move'
      oldId: string
      oldRevision: number
      record: NewRecord
      reason: string
    }
  | {
      type: 'checkpoint'
      agentId: string
      lastEntryId: number
      sourceKind?: 'agent' | 'workspace'
    }

async function plan(db: MemoryDb, context: OperationContext, op: Operation): Promise<Plan> {
  switch (op.type) {
    case 'write':
      return planWrite(db, context, op)
    case 'supersede':
      return planSupersede(db, context, op)
    case 'invalidate':
      return planInvalidate(db, context, op)
    case 'checkpoint':
      return planCheckpoint(db, context, op)
    case 'decline':
      return planDecline(db, context, op)
    case 'move':
      return planMove(db, context, op)
  }
}

export function applyOperation(
  db: MemoryDb,
  context: OperationContext,
  op: Operation,
): Promise<OperationResult & { replayed: boolean }> {
  return applyPlan(db, context, () => plan(db, context, op))
}

export function recordSharedRejection(
  db: MemoryDb,
  context: OperationContext,
  scope: Scope,
  content: string,
  reason: string,
) {
  return applyPlan(db, context, async () => {
    const result: OperationResult = { status: 'declined' }
    return {
      result,
      statements: [
        insertOp(db, context, 'shared_rejected', result),
        recordLedger(db, context, 'shared_rejected', scope, {
          content,
          reason,
        }),
      ],
    }
  })
}

export async function applyPlan(
  db: MemoryDb,
  context: OperationContext,
  makePlan: () => Promise<Plan>,
): Promise<OperationResult & { replayed: boolean }> {
  const earlier = await appliedResult(db, context.opId)
  if (earlier !== undefined) return { ...earlier, replayed: true }

  const plan = await makePlan()
  const pending = context.beforeBatch?.()
  if (pending) await pending
  if (context.operatorRequest !== undefined) {
    plan.statements.push(
      insertWorkspaceMemoryRequestStatement(db, {
        workspaceId: context.operatorRequest.workspaceId,
        requestId: context.operatorRequest.requestId,
        payloadHash: context.operatorRequest.payloadHash,
        resultJson: JSON.stringify(plan.result),
        createdAt: context.now,
      }),
    )
  }
  try {
    return { ...(await commitPlan(db, context, plan)), replayed: false }
  } catch (error) {
    if (uniqueKey(error) === 'memory_ops.op_id') {
      const applied = await appliedResult(db, context.opId)
      if (applied !== undefined) return { ...applied, replayed: true }
    }
    throw error
  }
}

function uniqueKey(error: unknown): string | undefined {
  return /UNIQUE constraint failed: ([\w., ]+)/.exec(errorText(error))?.[1]?.trim()
}

async function commitPlan(
  db: MemoryDb,
  context: OperationContext,
  { result, statements, claim }: Plan,
): Promise<OperationResult> {
  try {
    await runBatch(db, statements)
    return result
  } catch (error) {
    if (result.status !== 'applied') throw error
    const key = uniqueKey(error)
    const revisionClaim =
      key === 'revision_claims.target, revision_claims.target_id, revision_claims.revision'
    const duplicate = key === 'memory_records.id'
    const skillCollision = key === 'skills.agent_id, skills.name'
    const taskCollision = key === 'task_progress.agent_id, task_progress.slug'
    const target = duplicate
      ? { target: 'record' as const, id: result.recordId }
      : revisionClaim || skillCollision || (taskCollision && claim?.target === 'task')
        ? claim
        : undefined
    if (target !== undefined) {
      const reason = duplicate ? 'duplicate' : 'changed_during_write'
      const audit =
        target.target === 'task' && target.operation === 'task_write'
          ? taskWriteConflict(db, context, target.id, reason)
          : conflict(db, context, target.id, reason, target.target)
      const pending = context.beforeBatch?.()
      if (pending) await pending
      await runBatch(db, audit.statements)
      return audit.result
    }
    if (
      revisionClaim ||
      key === 'extraction_checkpoints.agent_id' ||
      key === 'workspace_extraction_checkpoints.workspace_id'
    )
      return { status: 'conflict', reason: 'changed_during_write' }
    throw error
  }
}
