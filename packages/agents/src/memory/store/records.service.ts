/**
 * Write operations service on memory records, and applying each at most once.
 *
 * @see docs/memory.md — Applying a write, Freshness
 *
 * @module
 */
import { errorText } from '../../lib/errors.ts'
import { runBatch } from '../../lib/reylo.ts'
import type { MemoryDb, RecordKind, RecordOrigin, Scope } from './db.ts'
import { planCheckpoint, planDecline } from './progress-plans.ts'
import { planInvalidate, planSupersede, planWrite } from './record-plans.ts'
import {
  appliedResult,
  conflict,
  insertOp,
  recordLedger,
  taskWriteConflict,
} from './statements.repository.ts'
import type { OperationContext, OperationResult, Plan } from './statements.repository.ts'

/** A record to write. The code that builds it from a job sets the scope, origin, and evidence. */
export interface NewRecord {
  scope: Scope
  kind: RecordKind
  content: string
  origin: RecordOrigin
  sourceAgentId: string
  /** Inclusive range of the entries of the source agent that the record rests on. */
  sourceEntries?: { from: number; to: number }
  /** 0 to 1; defaults to 0.5. */
  importance?: number
  /** For an agent record: the ID of the shared record it replaces for this agent. */
  overrides?: string
  /** For a shared fact or instruction that agent records cannot override. */
  required?: boolean
  observedAt: number
}

/** Trusted ownership and evidence of a record change, supplied by the running job or maintenance. */
export type RecordEvidence = Pick<NewRecord, 'scope' | 'origin' | 'sourceAgentId' | 'sourceEntries'>

/** A change the memory agent makes, applied as one operation. */
export type Operation =
  | { type: 'write'; record: NewRecord }
  /** Replace an active record of the same scope, named by ID at the revision the writer read. */
  | { type: 'supersede'; oldId: string; oldRevision: number; record: NewRecord }
  | {
      type: 'invalidate'
      id: string
      revision: number
      reason: string
      evidence: RecordEvidence
    }
  /** Keep a declined candidate in the ledger only. */
  | { type: 'decline'; candidate: string; reason: string }
  /** Record that extraction has covered an agent's entries through `lastEntryId`. */
  | { type: 'checkpoint'; agentId: string; lastEntryId: number }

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
  }
}

/**
 * Apply one operation at most once.
 *
 * @returns The operation's result, with `replayed` when an earlier attempt with the same `opId`
 * already applied it. A broken precondition returns `conflict` and writes only to the ledger.
 * @throws {@link TypeError} When the record breaks a rule the columns cannot express.
 */
export function applyOperation(
  db: MemoryDb,
  context: OperationContext,
  op: Operation,
): Promise<OperationResult & { replayed: boolean }> {
  return applyPlan(db, context, () => plan(db, context, op))
}

/** Record a rejected shared write in the ledger without changing any records. */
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

/**
 * Apply the batch `makePlan` builds at most once per `opId`, for changes other modules plan, such
 * as skills.
 *
 * @remarks
 * The plan reads its targets; if one changed before the batch, a revision claim fails, the batch
 * rolls back, and the result is `conflict`.
 */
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
    if (revisionClaim || key === 'extraction_checkpoints.agent_id')
      return { status: 'conflict', reason: 'changed_during_write' }
    throw error
  }
}
