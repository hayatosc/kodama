import { errorText } from '../../lib/errors.ts'
import { runBatch } from '../../lib/reylo.ts'
import {
  findWorkspaceMemoryRequest,
  insertWorkspaceMemoryRequestStatement,
} from './records.repository.ts'
import type { MemoryDb, RecordKind, RecordOrigin, Scope } from './db.ts'
import { planCheckpoint, planDecline } from './progress-plans.ts'
import { findMemoryRecordById } from './records.repository.ts'
import { planInvalidate, planMove, planRevise, planSupersede, planWrite } from './record-plans.ts'
import {
  appliedResult,
  conflict,
  insertOp,
  parseStoredResult,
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
  pinned?: boolean
  overrides?: string
  required?: boolean
  observedAt: number
  /** When the cited entry was said; compares evidence across sources. */
  evidenceAt?: number
}

export type RecordEvidence = Pick<
  NewRecord,
  | 'scope'
  | 'origin'
  | 'sourceKind'
  | 'sourceAgentId'
  | 'sourceMeta'
  | 'sourceEntries'
  | 'evidenceAt'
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

export async function reviseRecord(
  db: MemoryDb,
  scopes: readonly Scope[],
  { memoryId, content, expected }: { memoryId: string; content: string; expected: string },
  now: number,
): Promise<boolean> {
  const record = await findMemoryRecordById(db, memoryId)
  if (!record || !scopes.includes(record.scope)) return false
  if (record.status === 'active' && record.content === content) return true
  if (record.status !== 'active' || record.content !== expected)
    throw new Error('version_conflict: the memory changed')
  const opId = `operator-revise:${memoryId}:${record.revision}`
  const context = { opId, jobId: opId, runId: opId, actor: 'operator', now }
  const result = await applyPlan(db, context, async () => planRevise(db, context, record, content))
  if (result.status !== 'applied' || result.replayed)
    throw new Error('version_conflict: the memory changed')
  return true
}

export async function forgetRecord(
  db: MemoryDb,
  scopes: readonly Scope[],
  id: string,
  now: number,
): Promise<boolean> {
  const record = await findMemoryRecordById(db, id)
  if (!record || !scopes.includes(record.scope)) return false
  if (record.status !== 'active') return true
  const { scope, sourceAgentId, revision } = record
  const opId = `operator-forget:${id}:${revision}`
  const result = await applyOperation(
    db,
    { opId, jobId: opId, runId: opId, actor: 'operator', now },
    {
      type: 'invalidate',
      id,
      revision,
      reason: 'operator_request',
      evidence: { scope, sourceAgentId, origin: 'consolidation' },
    },
  )
  if (result.status !== 'applied') throw new Error('version_conflict: the memory changed')
  return true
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

async function priorOperatorResult(
  db: MemoryDb,
  context: OperationContext,
): Promise<(OperationResult & { replayed: boolean }) | undefined> {
  if (context.operatorRequest === undefined) return undefined
  const prior = await findWorkspaceMemoryRequest(
    db,
    context.operatorRequest.workspaceId,
    context.operatorRequest.requestId,
  )
  if (prior === undefined) return undefined
  if (prior.payloadHash !== context.operatorRequest.payloadHash) {
    return { status: 'conflict', reason: 'request_conflict', replayed: true }
  }
  const parsed = parseStoredResult(prior.resultJson)
  return parsed === undefined
    ? { status: 'conflict', reason: 'target_changed', replayed: true }
    : { ...parsed, replayed: true }
}

function appendOperatorReceipt(db: MemoryDb, context: OperationContext, plan: Plan): void {
  if (context.operatorRequest === undefined) return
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

export async function applyPlan(
  db: MemoryDb,
  context: OperationContext,
  makePlan: () => Promise<Plan>,
): Promise<OperationResult & { replayed: boolean }> {
  const prior = await priorOperatorResult(db, context)
  if (prior !== undefined) return prior
  const earlier =
    context.operatorRequest === undefined ? await appliedResult(db, context.opId) : undefined
  if (earlier !== undefined) return { ...earlier, replayed: true }

  const plan = await makePlan()
  const pending = context.beforeBatch?.()
  if (pending) await pending
  appendOperatorReceipt(db, context, plan)
  try {
    return { ...(await commitPlan(db, context, plan)), replayed: false }
  } catch (error) {
    const key = uniqueKey(error)
    if (
      key === 'memory_ops.op_id' ||
      key === 'workspace_memory_requests.workspace_id, workspace_memory_requests.request_id'
    ) {
      const raced = await priorOperatorResult(db, context)
      if (raced !== undefined) return raced
      if (key === 'memory_ops.op_id' && context.operatorRequest === undefined) {
        const applied = await appliedResult(db, context.opId)
        if (applied !== undefined) return { ...applied, replayed: true }
      }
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
  plan: Plan,
): Promise<OperationResult> {
  const { result, statements, claim } = plan
  try {
    await runBatch(db, statements)
    return result
  } catch (error) {
    const key = uniqueKey(error)
    if (key === 'workspace_memory_requests.workspace_id, workspace_memory_requests.request_id') {
      const raced = await priorOperatorResult(db, context)
      if (raced !== undefined) return raced
    }
    if (result.status !== 'applied') throw error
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
      appendOperatorReceipt(db, context, audit)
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
