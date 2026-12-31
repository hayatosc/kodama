import {
  findExtractionCheckpointRow,
  insertExtractionCheckpointStatement,
  updateExtractionCheckpointStatement,
} from './checkpoint.repository.ts'
import type { MemoryDb } from './db.ts'
import type { Operation } from './records.service.ts'
import { claimRevision, insertOp, recordLedger } from './statements.repository.ts'
import type { OperationContext, OperationResult, Plan, Statement } from './statements.repository.ts'

export async function planCheckpoint(
  db: MemoryDb,
  context: OperationContext,
  op: Extract<Operation, { type: 'checkpoint' }>,
): Promise<Plan> {
  const sourceKind = op.sourceKind ?? 'agent'
  const current = await findExtractionCheckpointRow(db, op.agentId, sourceKind)
  const claimId = sourceKind === 'workspace' ? `workspace:${op.agentId}` : op.agentId
  const result: OperationResult = { status: 'applied', recordId: claimId }
  if (current !== undefined && current.lastEntryId >= op.lastEntryId) {
    return { result, statements: [insertOp(db, context, op.type, result)] }
  }
  const advance: Statement[] =
    current === undefined
      ? [
          insertExtractionCheckpointStatement(
            db,
            op.agentId,
            op.lastEntryId,
            context.now,
            sourceKind,
          ),
        ]
      : [
          updateExtractionCheckpointStatement(db, {
            agentId: op.agentId,
            lastEntryId: op.lastEntryId,
            sourceKind,
            nextRevision: current.revision + 1,
            revision: current.revision,
            updatedAt: context.now,
          }),
          claimRevision(db, context, 'checkpoint', claimId, current.revision + 1),
        ]
  return {
    result,
    statements: [insertOp(db, context, op.type, result), ...advance],
  }
}

export async function planDecline(
  db: MemoryDb,
  context: OperationContext,
  op: Extract<Operation, { type: 'decline' }>,
): Promise<Plan> {
  const result: OperationResult = { status: 'declined' }
  return {
    result,
    statements: [
      insertOp(db, context, op.type, result),
      recordLedger(db, context, 'decline', '', { candidate: op.candidate, reason: op.reason }),
    ],
  }
}
