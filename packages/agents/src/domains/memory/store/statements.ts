import * as v from 'valibot'
import { prepareQuery } from '../../../shared/reylo.ts'
import { storedTerms } from '../../../shared/search-text.ts'
import type { MemoryDb, Scope } from './db.ts'
import { queries } from './queries/index.ts'

export type OperationResult =
  | { status: 'applied'; recordId: string }
  | { status: 'declined' }
  | { status: 'stale' }
  | { status: 'conflict'; reason: string }

export interface OperationContext {
  opId: string
  jobId: string
  runId: string
  actor: string
  now: number
  beforeBatch?: () => void | Promise<void>
  operatorRequest?: {
    workspaceId: string
    requestId: string
    payloadHash: string
  }
}

const operationResultSchema = v.variant('status', [
  v.object({ status: v.literal('applied'), recordId: v.string() }),
  v.object({ status: v.literal('declined') }),
  v.object({ status: v.literal('stale') }),
  v.object({ status: v.literal('conflict'), reason: v.string() }),
])

export type Statement = D1PreparedStatement
export type Statements = [Statement, ...Statement[]]

export function termStatements(db: MemoryDb, recordId: string, content: string): Statement[] {
  const terms = storedTerms(content)
  if (terms.length === 0) return []
  return [
    prepareQuery(db, queries.insertMemoryTerms, {
      recordId,
      termsJson: JSON.stringify(terms),
    }),
  ]
}

export function insertOp(
  db: MemoryDb,
  context: OperationContext,
  op: string,
  result: OperationResult,
): Statement {
  return prepareQuery(db, queries.insertMemoryOp, {
    opId: context.opId,
    jobId: context.jobId,
    op,
    resultJson: JSON.stringify(result),
    appliedAt: context.now,
  })
}

export function claimRevision(
  db: MemoryDb,
  context: OperationContext,
  target: 'record' | 'checkpoint' | 'skill' | 'task',
  targetId: string,
  revision: number,
): Statement {
  return prepareQuery(db, queries.insertRevisionClaim, {
    target,
    targetId,
    revision,
    opId: context.opId,
    claimedAt: context.now,
  })
}

export function newScopeRevision(): number {
  const [high = 0, low = 0] = crypto.getRandomValues(new Uint32Array(2))
  return high * 2 ** 20 + (low >>> 12)
}

export function bumpScope(db: MemoryDb, context: OperationContext, scope: Scope): Statement {
  return prepareQuery(db, queries.insertScopeRevisionUpsert, {
    scope,
    revision: newScopeRevision(),
    updatedAt: context.now,
  })
}

export function parseStoredResult(value: string): OperationResult | undefined {
  try {
    const parsed: unknown = JSON.parse(value)
    const result = v.safeParse(operationResultSchema, parsed)
    return result.success ? result.output : undefined
  } catch {
    return undefined
  }
}

export async function appliedResult(
  db: MemoryDb,
  opId: string,
): Promise<OperationResult | undefined> {
  const row = await queries.getMemoryOp.run(db, { opId })
  if (row === null) return undefined
  const parsed: unknown = JSON.parse(row.resultJson)
  return v.parse(operationResultSchema, parsed)
}

export type Plan = {
  result: OperationResult
  statements: Statements
  claim?:
    | { target: 'record' | 'skill'; id: string }
    | { target: 'task'; id: string; operation: 'task_write' | 'task_archived' }
}

export function recordLedger(
  db: MemoryDb,
  context: OperationContext,
  action: string,
  targetId: string,
  detail: unknown,
  target: 'record' | 'skill' | 'task' = 'record',
): Statement {
  return prepareQuery(db, queries.insertMemoryLedger, {
    at: context.now,
    runId: context.runId,
    opId: context.opId,
    actor: context.actor,
    action,
    target,
    targetId,
    detailJson: JSON.stringify(detail),
  })
}

export function conflict(
  db: MemoryDb,
  context: OperationContext,
  targetId: string,
  reason: string,
  target: 'record' | 'skill' | 'task' = 'record',
): Plan {
  return {
    result: { status: 'conflict', reason },
    statements: [
      prepareQuery(db, queries.insertMemoryConflict, {
        at: context.now,
        runId: context.runId,
        opId: context.opId,
        actor: context.actor,
        target,
        targetId,
        detailJson: JSON.stringify({ reason }),
      }),
    ],
  }
}

export function taskWriteConflict(
  db: MemoryDb,
  context: OperationContext,
  targetId: string,
  reason: string,
): Plan {
  const audit = conflict(db, context, targetId, reason, 'task')
  audit.statements.unshift(insertOp(db, context, 'task_write', audit.result))
  return audit
}
