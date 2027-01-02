import { sha256Hex } from '../../../shared/hash.ts'
import type { AgentEnv } from '../../../env.ts'
import type { WorkspaceMemoryMutation, WorkspaceMemoryMutationResult } from '../../../protocol.ts'
import { memoryDb, parseScope } from '../store/db.ts'
import type { MemoryRecord } from '../store/db.ts'
import { queries } from '../store/queries/index.ts'
import type { NewRecord } from '../store/records.ts'
import { applyOperation } from '../store/records.ts'
import { findMemoryRecordById } from '../store/records-db.ts'
import { parseStoredResult } from '../store/statements.ts'
import type { OperationContext } from '../store/statements.ts'
import { parseSourceMeta, workspaceMemoryScopes, workspaceStub } from './read.ts'
import { workspaceObjectName } from '../../../protocol/object-names.ts'

function contextFor(
  workspaceId: string,
  requestId: string,
  payloadHash: string,
  now: number,
): OperationContext {
  return {
    opId: `${workspaceId}:${requestId}`,
    jobId: `operator:${workspaceId}`,
    runId: requestId,
    actor: 'operator',
    now,
    operatorRequest: { workspaceId, requestId, payloadHash },
  }
}

function operatorMeta(
  workspaceId: string,
  record: MemoryRecord,
  extra: Record<string, unknown>,
): string {
  const previous = parseSourceMeta(record.sourceMeta)
  return JSON.stringify({
    ...previous,
    editedBy: 'operator',
    workspaceId,
    previousRecordId: record.id,
    ...extra,
  })
}

export async function mutateWorkspaceMemory(
  env: AgentEnv,
  workspaceId: string,
  request: WorkspaceMemoryMutation,
): Promise<WorkspaceMemoryMutationResult> {
  const stub = workspaceStub(env, workspaceId)
  const state = await stub.workspaceState()
  if (state.status !== 'active') throw new TypeError(`workspace_unavailable: ${workspaceId}`)
  const context = await workspaceMemoryScopes(env, workspaceId)
  const db = memoryDb(env.MEMORY_DB)
  const payloadHash = await sha256Hex(
    JSON.stringify({
      action: request.action,
      memoryId: request.memoryId,
      revision: request.revision,
      content: request.content ?? null,
      kind: request.kind ?? null,
      importance: request.importance ?? null,
      scope: request.scope ?? null,
    }),
  )
  const prior = await queries.getWorkspaceMemoryRequest.run(db, {
    workspaceId,
    requestId: request.requestId,
  })
  if (prior !== null) {
    if (prior.payloadHash !== payloadHash) {
      return { status: 'conflict', reason: 'request_conflict' }
    }
    const parsed = parseStoredResult(prior.resultJson)
    if (parsed === undefined) return { status: 'conflict', reason: 'target_changed' }
    return mutationResult(parsed, request.memoryId)
  }
  const replayReceipt = async (): Promise<WorkspaceMemoryMutationResult | undefined> => {
    const receipt = await queries.getWorkspaceMemoryRequest.run(db, {
      workspaceId,
      requestId: request.requestId,
    })
    if (receipt === null) return undefined
    if (receipt.payloadHash !== payloadHash) {
      return { status: 'conflict', reason: 'request_conflict' }
    }
    const parsed = parseStoredResult(receipt.resultJson)
    if (parsed === undefined) return { status: 'conflict', reason: 'target_changed' }
    return mutationResult(parsed, request.memoryId)
  }
  const old = await findMemoryRecordById(db, request.memoryId)
  if (old === undefined || old.status !== 'active') {
    return (await replayReceipt()) ?? { status: 'conflict', reason: 'target_changed' }
  }
  if (!context.scopes.includes(parseScope(old.scope))) {
    throw new TypeError('workspace_memory_denied: record is outside this workspace')
  }
  if (old.revision !== request.revision) {
    return (await replayReceipt()) ?? { status: 'conflict', reason: 'target_changed' }
  }
  const now = Date.now()
  const opContext = contextFor(workspaceId, request.requestId, payloadHash, now)
  const replayAfterRace = async (error: unknown): Promise<WorkspaceMemoryMutationResult> => {
    const raced = await queries.getWorkspaceMemoryRequest.run(db, {
      workspaceId,
      requestId: request.requestId,
    })
    if (raced === null) throw error
    if (raced.payloadHash !== payloadHash) {
      return { status: 'conflict', reason: 'request_conflict' }
    }
    const parsed = parseStoredResult(raced.resultJson)
    if (parsed === undefined) return { status: 'conflict', reason: 'target_changed' }
    return mutationResult(parsed, request.memoryId)
  }
  if (request.action === 'delete') {
    let result
    try {
      result = await applyOperation(db, opContext, {
        type: 'invalidate',
        id: old.id,
        revision: old.revision,
        reason: 'operator deleted',
        evidence: {
          scope: old.scope,
          origin: old.origin,
          sourceKind: old.sourceKind ?? 'agent',
          sourceAgentId: old.sourceAgentId,
          operatorEdit: true,
        },
      })
    } catch (error) {
      return replayAfterRace(error)
    }
    if (result.status === 'applied') await notifyMemoryChanged(env, workspaceId, [old.scope])
    return mutationResult(result, old.id)
  }
  if (request.action === 'correct' || request.action === 'move') {
    if (
      (old.sourceKind ?? 'agent') === 'workspace' &&
      old.sourceEntryFrom !== null &&
      old.sourceEntryTo !== null
    ) {
      const meta = parseSourceMeta(old.sourceMeta)
      const sourceStub = workspaceStub(env, old.sourceAgentId)
      const evidence = await sourceStub
        .workspaceEvidenceMeta({ from: old.sourceEntryFrom, to: old.sourceEntryTo })
        .catch(() => undefined)
      if (
        evidence === undefined ||
        (meta.messageId !== undefined && evidence.messageId !== meta.messageId)
      ) {
        return { status: 'conflict', reason: 'source_unavailable' }
      }
    }
  }
  if (request.action === 'correct') {
    const record: NewRecord = {
      scope: old.scope,
      kind: request.kind ?? old.kind,
      content: (request.content ?? old.content).trim(),
      origin: old.origin,
      sourceKind: old.sourceKind ?? 'agent',
      sourceAgentId: old.sourceAgentId,
      sourceMeta: operatorMeta(workspaceId, old, { action: 'correct' }),
      operatorEdit: true,
      ...(old.sourceEntryFrom === null || old.sourceEntryTo === null
        ? {}
        : { sourceEntries: { from: old.sourceEntryFrom, to: old.sourceEntryTo } }),
      importance: request.importance ?? old.importance,
      pinned: old.pinned,
      required: old.required,
      ...(old.overrides === null ? {} : { overrides: old.overrides }),
      observedAt: now,
    }
    let result
    try {
      result = await applyOperation(db, opContext, {
        type: 'supersede',
        oldId: old.id,
        oldRevision: old.revision,
        record,
      })
    } catch (error) {
      return replayAfterRace(error)
    }
    if (result.status === 'applied') await notifyMemoryChanged(env, workspaceId, [old.scope])
    return mutationResult(result, result.status === 'applied' ? result.recordId : old.id)
  }
  const target = parseScope(request.scope ?? old.scope)
  if (!context.scopes.includes(target)) {
    throw new TypeError('workspace_memory_denied: target scope is outside this workspace')
  }
  if (target === old.scope) return { status: 'conflict', reason: 'target_changed' }
  if (old.required && !target.startsWith('shared:')) {
    return { status: 'conflict', reason: 'target_changed' }
  }
  if (old.overrides !== null && !target.startsWith('agent:')) {
    return { status: 'conflict', reason: 'target_changed' }
  }
  const record: NewRecord = {
    scope: target,
    kind: request.kind ?? old.kind,
    content: (request.content ?? old.content).trim(),
    origin: old.origin,
    sourceKind: old.sourceKind ?? 'agent',
    sourceAgentId: old.sourceAgentId,
    sourceMeta: operatorMeta(workspaceId, old, { action: 'move', fromScope: old.scope }),
    importance: request.importance ?? old.importance,
    pinned: old.pinned,
    required: old.required,
    ...(old.overrides === null ? {} : { overrides: old.overrides }),
    ...(old.sourceEntryFrom === null || old.sourceEntryTo === null
      ? {}
      : { sourceEntries: { from: old.sourceEntryFrom, to: old.sourceEntryTo } }),
    observedAt: now,
  }
  let moved
  try {
    moved = await applyOperation(db, opContext, {
      type: 'move',
      oldId: old.id,
      oldRevision: old.revision,
      record,
      reason: `moved to ${target}`,
    })
  } catch (error) {
    return replayAfterRace(error)
  }
  if (moved.status === 'applied') await notifyMemoryChanged(env, workspaceId, [old.scope, target])
  return mutationResult(moved, old.id)
}

async function notifyMemoryChanged(
  env: AgentEnv,
  workspaceId: string,
  scopes: string[],
): Promise<void> {
  try {
    await env.AGENTS.getByName(workspaceObjectName(workspaceId)).workspaceMemoryChangedFor(scopes)
  } catch {
    return
  }
}

function mutationResult(
  result: { status: string; recordId?: string; reason?: string },
  fallbackId: string,
): WorkspaceMemoryMutationResult {
  if (result.status === 'applied') {
    return { status: 'applied', memoryId: result.recordId ?? fallbackId }
  }
  if (result.status === 'conflict' || result.status === 'stale' || result.status === 'declined') {
    return {
      status: result.status,
      ...(result.reason === undefined ? {} : { reason: result.reason }),
    }
  }
  return { status: 'conflict', reason: result.status }
}
