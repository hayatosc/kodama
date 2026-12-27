import { sha256Hex } from '../../lib/hash.ts'
import { SEARCH_VERSION } from '../../lib/search-text.ts'
import type { MemoryDb, MemoryRecord, RecordKind } from './db.ts'
import {
  findActiveDuplicateMemoryRecord,
  findMemoryRecordById,
  insertMemoryRecordStatement,
  invalidateMemoryRecordStatement,
  supersedeMemoryRecordStatement,
  updateMemoryRecordContentStatements,
  updateMemoryRecordImportanceStatement,
  updateMemoryOverrideTargetStatement,
  updateMemoryRecordOperatorStatement,
} from './records.repository.ts'
import type { NewRecord, Operation, RecordEvidence } from './records.service.ts'
import {
  bumpScope,
  claimRevision,
  conflict,
  insertOp,
  recordLedger,
  termStatements,
} from './statements.repository.ts'
import type {
  OperationContext,
  OperationResult,
  Plan,
  Statement,
  Statements,
} from './statements.repository.ts'

export function recordId(record: NewRecord): Promise<string> {
  return sha256Hex(
    JSON.stringify(
      record.sourceKind === 'workspace'
        ? [
            record.scope,
            record.kind,
            record.content,
            'workspace',
            record.sourceAgentId,
            record.sourceEntries?.from ?? null,
          ]
        : [
            record.scope,
            record.kind,
            record.content,
            record.sourceAgentId,
            record.sourceEntries?.from ?? null,
          ],
    ),
  )
}

function sameRecordIdentity(old: MemoryRecord, record: NewRecord): boolean {
  return (
    old.scope === record.scope &&
    old.kind === record.kind &&
    old.content === record.content &&
    (old.sourceKind ?? 'agent') === (record.sourceKind ?? 'agent') &&
    old.sourceAgentId === record.sourceAgentId &&
    (old.sourceEntryFrom ?? null) === (record.sourceEntries?.from ?? null) &&
    (old.sourceEntryTo ?? null) === (record.sourceEntries?.to ?? null)
  )
}

async function allocateRecordId(
  db: MemoryDb,
  record: NewRecord,
  baseId: string,
): Promise<{ id: string } | { duplicate: true }> {
  const active = await findActiveDuplicateMemoryRecord(db, {
    scope: record.scope,
    kind: record.kind,
    content: record.content,
    sourceKind: record.sourceKind ?? 'agent',
    sourceAgentId: record.sourceAgentId,
    sourceEntryFrom: record.sourceEntries?.from ?? null,
    sourceEntryTo: record.sourceEntries?.to ?? null,
  })
  if (active !== undefined) return { duplicate: true }
  let candidate = baseId
  let existing = await findMemoryRecordById(db, candidate)
  if (existing === undefined) return { id: candidate }
  if (existing.status === 'active') return { duplicate: true }
  while (existing !== undefined) {
    candidate = await sha256Hex(JSON.stringify([baseId, existing.id]))
    existing = await findMemoryRecordById(db, candidate)
    if (existing?.status === 'active') return { duplicate: true }
  }
  return { id: candidate }
}

function affectsAlwaysLoaded(record: { kind: RecordKind; overrides?: string | null }): boolean {
  return record.kind === 'fact' || record.kind === 'instruction' || record.overrides != null
}

function isStale(old: MemoryRecord, record: RecordEvidence): boolean {
  const newer = record.sourceEntries?.to
  return newer === undefined || (old.sourceEntryTo !== null && newer <= old.sourceEntryTo)
}

function sameSource(old: MemoryRecord, evidence: RecordEvidence): boolean {
  return (
    old.sourceAgentId === evidence.sourceAgentId &&
    (old.sourceKind ?? 'agent') === (evidence.sourceKind ?? 'agent')
  )
}

// A lesson a room taught one agent may be corrected in that agent's own conversation or in
// another room. Entry numbers are local to a source, so recency is compared by time, and evidence
// without a known time does not replace anything.
function correctsWorkspaceLesson(old: MemoryRecord, evidence: RecordEvidence): boolean {
  return (
    old.sourceKind === 'workspace' &&
    old.scope.startsWith('agent:') &&
    (evidence.sourceKind === 'workspace' || old.scope === `agent:${evidence.sourceAgentId}`)
  )
}

// The owner may ask an agent in a workspace to replace what it remembers from its own conversation.
function replacesOnRequest(old: MemoryRecord, evidence: RecordEvidence): boolean {
  return (
    evidence.origin === 'remember' &&
    evidence.sourceKind === 'workspace' &&
    old.scope.startsWith('agent:') &&
    old.scope === evidence.scope
  )
}

function mayReplace(old: MemoryRecord, evidence: RecordEvidence): boolean {
  return (
    sameSource(old, evidence) ||
    correctsWorkspaceLesson(old, evidence) ||
    replacesOnRequest(old, evidence)
  )
}

function isOutdated(old: MemoryRecord, evidence: RecordEvidence): boolean {
  if (sameSource(old, evidence)) return isStale(old, evidence)
  return evidence.evidenceAt === undefined || evidence.evidenceAt <= old.observedAt
}

function validateRecord(record: NewRecord): void {
  if (record.content.length === 0 || record.content.length > 2_000) {
    throw new TypeError('A record has 1–2000 characters')
  }
  const importance = record.importance ?? 0.5
  if (importance < 0 || importance > 1) throw new TypeError('importance is between 0 and 1')
  if (record.overrides !== undefined && !record.scope.startsWith('agent:')) {
    throw new TypeError('Only an agent record overrides a shared record')
  }
  if (
    record.required === true &&
    !(
      record.scope.startsWith('shared:') &&
      (record.kind === 'fact' || record.kind === 'instruction')
    )
  ) {
    throw new TypeError('Only a shared fact or instruction is required')
  }
}

export function insertRecord(
  db: MemoryDb,
  context: OperationContext,
  id: string,
  record: NewRecord,
): Statement[] {
  validateRecord(record)
  const row = insertMemoryRecordStatement(db, {
    id,
    scope: record.scope,
    kind: record.kind,
    content: record.content,
    searchVersion: SEARCH_VERSION,
    origin: record.origin,
    sourceKind: record.sourceKind ?? 'agent',
    sourceAgentId: record.sourceAgentId,
    sourceMetaJson: record.sourceMeta ?? null,
    sourceEntryFrom: record.sourceEntries?.from ?? null,
    sourceEntryTo: record.sourceEntries?.to ?? null,
    runId: context.runId,
    importance: record.importance ?? 0.5,
    pinned: record.pinned ?? false,
    required: record.required ?? false,
    overrides: record.overrides ?? null,
    observedAt: record.observedAt,
    createdAt: context.now,
    updatedAt: context.now,
  })
  return [row, ...termStatements(db, id, record.content)]
}

export function guardedStatusUpdate(
  db: MemoryDb,
  context: OperationContext,
  id: string,
  revision: number,
  change: { status: 'superseded'; supersededBy: string } | { status: 'invalid' },
): Statement[] {
  const nextRevision = revision + 1
  const update =
    change.status === 'superseded'
      ? supersedeMemoryRecordStatement(db, {
          id,
          revision,
          supersededBy: change.supersededBy,
          nextRevision,
          updatedAt: context.now,
        })
      : invalidateMemoryRecordStatement(db, {
          id,
          revision,
          nextRevision,
          updatedAt: context.now,
        })
  return [update, claimRevision(db, context, 'record', id, nextRevision)]
}

export async function planWrite(
  db: MemoryDb,
  context: OperationContext,
  op: Extract<Operation, { type: 'write' }>,
): Promise<Plan> {
  const id = await recordId(op.record)
  const result: OperationResult = { status: 'applied', recordId: id }
  const statements: Statements = [
    insertOp(db, context, op.type, result),
    ...insertRecord(db, context, id, op.record),
    recordLedger(db, context, 'write', id, { origin: op.record.origin }),
  ]
  if (affectsAlwaysLoaded(op.record)) {
    statements.push(bumpScope(db, context, op.record.scope))
  }
  return { result, statements }
}

export async function planSupersede(
  db: MemoryDb,
  context: OperationContext,
  op: Extract<Operation, { type: 'supersede' }>,
): Promise<Plan> {
  const old = await findMemoryRecordById(db, op.oldId)
  if (old === undefined || old.status !== 'active' || old.revision !== op.oldRevision) {
    return conflict(db, context, op.oldId, 'target_changed')
  }
  if (old.scope !== op.record.scope) return conflict(db, context, op.oldId, 'other_scope')
  const reorganizes = op.record.origin === 'consolidation' || op.record.origin === 'shared'
  if (!reorganizes && !mayReplace(old, op.record)) {
    return conflict(db, context, op.oldId, 'other_agent')
  }
  const preserved: NewRecord = reorganizes
    ? {
        ...op.record,
        sourceKind: old.sourceKind ?? 'agent',
        sourceAgentId: old.sourceAgentId,
        ...(op.record.operatorEdit || old.sourceMeta === null || old.sourceMeta === undefined
          ? {}
          : { sourceMeta: old.sourceMeta }),
      }
    : op.record
  const record: NewRecord =
    reorganizes && preserved.sourceEntries === undefined && old.sourceEntryTo !== null
      ? {
          ...preserved,
          sourceEntries: {
            from: old.sourceEntryFrom ?? old.sourceEntryTo,
            to: old.sourceEntryTo,
          },
        }
      : preserved
  if (!reorganizes && !record.operatorEdit && isOutdated(old, record)) {
    const result: OperationResult = { status: 'stale' }
    return {
      result,
      statements: [
        insertOp(db, context, op.type, result),
        recordLedger(db, context, 'decline_stale', op.oldId, { content: op.record.content }),
      ],
    }
  }
  const baseId = await recordId(record)
  if (sameRecordIdentity(old, record) && record.operatorEdit === true) {
    validateRecord(record)
    const nextRevision = old.revision + 1
    const statements: Statements = [
      insertOp(db, context, op.type, { status: 'applied', recordId: old.id }),
      updateMemoryRecordOperatorStatement(db, {
        id: old.id,
        revision: old.revision,
        importance: record.importance ?? old.importance,
        sourceMetaJson: record.sourceMeta ?? old.sourceMeta ?? null,
        observedAt: record.observedAt,
        nextRevision,
        updatedAt: context.now,
      }),
      claimRevision(db, context, 'record', old.id, nextRevision),
      recordLedger(db, context, 'operator_edit', old.id, { content: record.content }),
      bumpScope(db, context, old.scope),
    ]
    return {
      result: { status: 'applied', recordId: old.id },
      statements,
      claim: { target: 'record', id: old.id },
    }
  }
  if (
    sameRecordIdentity(old, record) &&
    record.origin === 'consolidation' &&
    record.scope.startsWith('agent:')
  ) {
    validateRecord(record)
    const { importance } = record
    if (
      importance === undefined ||
      importance === old.importance ||
      (record.overrides !== undefined && record.overrides !== old.overrides) ||
      (record.sourceEntries?.to ?? null) !== old.sourceEntryTo
    )
      return conflict(db, context, old.id, 'duplicate')

    const nextRevision = old.revision + 1
    const statements: Statements = [
      insertOp(db, context, op.type, { status: 'applied', recordId: old.id }),
      updateMemoryRecordImportanceStatement(db, {
        id: old.id,
        revision: old.revision,
        importance,
        nextRevision,
        updatedAt: context.now,
      }),
      claimRevision(db, context, 'record', old.id, nextRevision),
      recordLedger(db, context, 'adjust_importance', old.id, {
        from: old.importance,
        to: importance,
      }),
    ]
    if (affectsAlwaysLoaded(old)) statements.push(bumpScope(db, context, old.scope))
    return {
      result: { status: 'applied', recordId: old.id },
      statements,
      claim: { target: 'record', id: old.id },
    }
  }
  const allocated = await allocateRecordId(db, record, baseId)
  if ('duplicate' in allocated) return conflict(db, context, baseId, 'duplicate')
  const id = allocated.id
  const result: OperationResult = { status: 'applied', recordId: id }
  const replacement =
    record.scope.startsWith('agent:') && record.overrides === undefined && old.overrides !== null
      ? { ...record, overrides: old.overrides }
      : record
  const statements: Statements = [
    insertOp(db, context, op.type, result),
    ...guardedStatusUpdate(db, context, op.oldId, op.oldRevision, {
      status: 'superseded',
      supersededBy: id,
    }),
    ...insertRecord(db, context, id, replacement),
    recordLedger(db, context, 'supersede', id, { replaces: op.oldId }),
  ]
  if (record.operatorEdit === true && record.scope.startsWith('shared:')) {
    // An agent's own record that replaces this shared one keeps replacing the corrected text.
    statements.push(
      updateMemoryOverrideTargetStatement(db, {
        oldId: op.oldId,
        newId: id,
        updatedAt: context.now,
      }),
    )
  }
  if (affectsAlwaysLoaded(replacement) || affectsAlwaysLoaded(old)) {
    statements.push(bumpScope(db, context, record.scope))
  }
  return { result, statements, claim: { target: 'record', id: op.oldId } }
}

export function planRevise(
  db: MemoryDb,
  context: OperationContext,
  old: MemoryRecord,
  content: string,
): Plan {
  const nextRevision = old.revision + 1
  const result: OperationResult = { status: 'applied', recordId: old.id }
  const statements: Statements = [
    insertOp(db, context, 'revise', result),
    ...updateMemoryRecordContentStatements(db, {
      id: old.id,
      revision: old.revision,
      content,
      nextRevision,
      updatedAt: context.now,
    }),
    claimRevision(db, context, 'record', old.id, nextRevision),
    recordLedger(db, context, 'revise', old.id, { from: old.content, to: content }),
  ]
  if (affectsAlwaysLoaded(old)) statements.push(bumpScope(db, context, old.scope))
  return { result, statements, claim: { target: 'record', id: old.id } }
}

export async function planInvalidate(
  db: MemoryDb,
  context: OperationContext,
  op: Extract<Operation, { type: 'invalidate' }>,
): Promise<Plan> {
  const old = await findMemoryRecordById(db, op.id)
  if (old === undefined || old.status !== 'active' || old.revision !== op.revision) {
    return conflict(db, context, op.id, 'target_changed')
  }
  if (old.scope !== op.evidence.scope) return conflict(db, context, op.id, 'other_scope')
  if (op.evidence.origin !== 'consolidation' && !mayReplace(old, op.evidence)) {
    return conflict(db, context, op.id, 'other_agent')
  }
  if (
    !op.evidence.operatorEdit &&
    op.evidence.origin !== 'consolidation' &&
    isOutdated(old, op.evidence)
  ) {
    const result: OperationResult = { status: 'stale' }
    return {
      result,
      statements: [
        insertOp(db, context, op.type, result),
        recordLedger(db, context, 'decline_stale', op.id, { reason: op.reason }),
      ],
    }
  }
  const result: OperationResult = { status: 'applied', recordId: op.id }
  const statements: Statements = [
    insertOp(db, context, op.type, result),
    ...guardedStatusUpdate(db, context, op.id, op.revision, { status: 'invalid' }),
    recordLedger(db, context, 'invalidate', op.id, { reason: op.reason }),
  ]
  if (affectsAlwaysLoaded(old)) statements.push(bumpScope(db, context, old.scope))
  return { result, statements, claim: { target: 'record', id: op.id } }
}

export async function planMove(
  db: MemoryDb,
  context: OperationContext,
  op: Extract<Operation, { type: 'move' }>,
): Promise<Plan> {
  const old = await findMemoryRecordById(db, op.oldId)
  if (old === undefined || old.status !== 'active' || old.revision !== op.oldRevision) {
    return conflict(db, context, op.oldId, 'target_changed')
  }
  if (old.scope === op.record.scope) return conflict(db, context, op.oldId, 'target_changed')
  if (
    old.sourceAgentId !== op.record.sourceAgentId ||
    (old.sourceKind ?? 'agent') !== (op.record.sourceKind ?? 'agent')
  ) {
    return conflict(db, context, op.oldId, 'other_agent')
  }
  const baseId = await recordId(op.record)
  const allocated = await allocateRecordId(db, op.record, baseId)
  if ('duplicate' in allocated) return conflict(db, context, baseId, 'duplicate')
  const id = allocated.id
  const result: OperationResult = { status: 'applied', recordId: id }
  const statements: Statements = [
    insertOp(db, context, op.type, result),
    ...insertRecord(db, context, id, op.record),
    ...guardedStatusUpdate(db, context, old.id, old.revision, { status: 'invalid' }),
    recordLedger(db, context, 'move', id, {
      from: old.id,
      fromScope: old.scope,
      reason: op.reason,
    }),
    bumpScope(db, context, op.record.scope),
  ]
  if (old.scope !== op.record.scope) statements.push(bumpScope(db, context, old.scope))
  return { result, statements, claim: { target: 'record', id: old.id } }
}
