import { sha256Hex } from '../lib/hash.ts'
import type { AgentEnv } from '../env.ts'
import { workspaceObjectName } from '../lib/workspace-object-name.ts'
import { managementDb } from '../control-plane/db.ts'
import { findAgentById } from '../control-plane/registry.repository.ts'
import { parseEnum } from '../lib/reylo.ts'
import {
  RECORD_KINDS,
  RECORD_ORIGINS,
  memoryDb,
  parseMemoryRecord,
  parseScope,
} from './store/db.ts'
import type { MemoryRecord, Scope } from './store/db.ts'
import { queries } from './store/queries/index.ts'
import { applyOperation } from './store/records.service.ts'
import { findMemoryRecordById } from './store/records.repository.ts'
import { parseStoredResult } from './store/statements.repository.ts'
import type { OperationContext } from './store/statements.repository.ts'
import type { NewRecord } from './store/records.service.ts'
import type {
  WorkspaceMemoryMutation,
  WorkspaceMemoryMutationResult,
  WorkspaceMemoryPage,
  WorkspaceMemoryQuery,
  WorkspaceMemorySourceOpenResult,
  WorkspaceMemoryView,
} from '../protocol.ts'

function workspaceStub(env: AgentEnv, workspaceId: string) {
  return env.AGENTS.getByName(workspaceObjectName(workspaceId))
}

export async function workspaceMemoryScopes(
  env: AgentEnv,
  workspaceId: string,
): Promise<{ workspaceId: string; memberIds: string[]; scopes: Scope[]; sharedSpaces: string[] }> {
  const stub = workspaceStub(env, workspaceId)
  const state = await stub.workspaceState()
  if (state.status !== 'active') throw new TypeError(`workspace_unavailable: ${workspaceId}`)
  const extraction = await stub.workspaceExtractionContext()
  const shared = extraction.sharedSpaces
  const scopes: Scope[] = [
    parseScope(`workspace:${workspaceId}`),
    ...state.memberIds.map((id) => parseScope(`agent:${id}`)),
    ...shared.map((space) => parseScope(`shared:${space}`)),
  ]
  return { workspaceId, memberIds: state.memberIds, scopes, sharedSpaces: shared }
}

export async function listWorkspaceMemoryViews(
  env: AgentEnv,
  workspaceId: string,
  query: WorkspaceMemoryQuery,
): Promise<WorkspaceMemoryPage> {
  const stub = workspaceStub(env, workspaceId)
  const state = await stub.workspaceState()
  const context = await workspaceMemoryScopes(env, workspaceId)
  const rows = await queries.listWorkspaceMemoryRecords.run(memoryDb(env.MEMORY_DB), {
    scopesJson: JSON.stringify(context.scopes),
    kind: query.kind ?? '',
    before: query.before ?? '',
    limit: (query.limit ?? 50) + 1,
  })
  const records = rows.slice(0, query.limit ?? 50).map(parseMemoryRecord)
  const memories = await Promise.all(
    records.map(async (record) => {
      const view = workspaceMemoryViewOf(record, state.memberIds, state.status)
      if (view.source.kind === 'workspace' && view.source.entries !== undefined) {
        const meta = parseSourceMeta(record.sourceMeta)
        const sourceStub = workspaceStub(env, record.sourceAgentId)
        const evidence = await sourceStub
          .workspaceEvidenceMeta(view.source.entries)
          .catch(() => undefined)
        if (
          evidence === undefined ||
          (meta.messageId !== undefined && evidence.messageId !== meta.messageId)
        ) {
          view.source.available = false
        }
      }
      return view
    }),
  )
  return {
    memories,
    sharedScopes: context.sharedSpaces.map((space) => `shared:${space}`),
    ...(rows.length > (query.limit ?? 50) ? { nextBefore: memories.at(-1)?.memoryId } : {}),
  }
}

export function workspaceMemoryViewOf(
  record: MemoryRecord,
  memberIds: readonly string[],
  workspaceStatus: string,
): WorkspaceMemoryView {
  const scope = parseScope(record.scope)
  const scopeKind = scope.startsWith('workspace:')
    ? 'workspace'
    : scope.startsWith('agent:')
      ? 'agent'
      : 'shared'
  const sourceKind = record.sourceKind ?? 'agent'
  const meta = parseSourceMeta(record.sourceMeta)
  const available =
    workspaceStatus === 'active' &&
    (sourceKind === 'workspace' ||
      sourceKind === 'memory' ||
      (sourceKind === 'agent' && memberIds.includes(record.sourceAgentId)))
  return {
    memoryId: record.id,
    scope,
    scopeKind,
    kind: parseEnum(RECORD_KINDS, record.kind, 'record kind'),
    content: record.content,
    origin: parseEnum(RECORD_ORIGINS, record.origin, 'record origin'),
    importance: record.importance,
    pinned: Boolean(record.pinned),
    required: Boolean(record.required),
    overrides: record.overrides !== null,
    observedAt: record.observedAt,
    createdAt: record.createdAt,
    revision: record.revision,
    source: {
      kind: sourceKind,
      id: record.sourceAgentId,
      entries:
        record.sourceEntryFrom === null || record.sourceEntryTo === null
          ? undefined
          : { from: record.sourceEntryFrom, to: record.sourceEntryTo },
      actorKind: meta.actorKind,
      actorAgentId: meta.actorAgentId,
      mentions: meta.mentions,
      everyone: meta.everyone,
      replyToMessageId: meta.replyToMessageId,
      available,
    },
  }
}

function parseSourceMeta(value: string | null | undefined): {
  actorKind?: 'operator' | 'agent'
  actorAgentId?: string | null
  mentions?: string[]
  everyone?: boolean
  replyToMessageId?: string | null
  messageId?: string
} {
  if (value === null || value === undefined) return {}
  try {
    const parsed: unknown = JSON.parse(value)
    if (typeof parsed !== 'object' || parsed === null) return {}
    const meta: Record<string, unknown> = Object.fromEntries(Object.entries(parsed))
    return {
      ...(meta['actorKind'] === 'operator' || meta['actorKind'] === 'agent'
        ? { actorKind: meta['actorKind'] }
        : {}),
      ...(typeof meta['actorAgentId'] === 'string' || meta['actorAgentId'] === null
        ? { actorAgentId: meta['actorAgentId'] }
        : {}),
      ...(Array.isArray(meta['mentions']) &&
      meta['mentions'].every((item) => typeof item === 'string')
        ? { mentions: meta['mentions'] }
        : {}),
      ...(typeof meta['everyone'] === 'boolean' ? { everyone: meta['everyone'] } : {}),
      ...(typeof meta['replyToMessageId'] === 'string' || meta['replyToMessageId'] === null
        ? { replyToMessageId: meta['replyToMessageId'] }
        : {}),
      ...(typeof meta['messageId'] === 'string' ? { messageId: meta['messageId'] } : {}),
    }
  } catch {
    return {}
  }
}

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

export async function openWorkspaceMemorySource(
  env: AgentEnv,
  workspaceId: string,
  memoryId: string,
): Promise<WorkspaceMemorySourceOpenResult> {
  const unavailable: WorkspaceMemorySourceOpenResult = { available: false }
  const stub = workspaceStub(env, workspaceId)
  const state = await stub.workspaceState()
  if (state.status !== 'active') return unavailable
  const context = await workspaceMemoryScopes(env, workspaceId)
  const db = memoryDb(env.MEMORY_DB)
  const record = await findMemoryRecordById(db, memoryId)
  if (record === undefined || record.status !== 'active') return unavailable
  if (!context.scopes.includes(parseScope(record.scope))) return unavailable
  if (record.sourceEntryFrom === null || record.sourceEntryTo === null) return unavailable
  if ((record.sourceKind ?? 'agent') === 'agent') {
    if (record.scope !== `agent:${record.sourceAgentId}`) return unavailable
    if (!context.memberIds.includes(record.sourceAgentId)) return unavailable
    const agent = await findAgentById(managementDb(env.MANAGEMENT_DB), record.sourceAgentId)
    if (
      agent === undefined ||
      agent.kind !== 'working' ||
      !['active', 'pausing', 'paused', 'archived'].includes(agent.status)
    ) {
      return unavailable
    }
    const page = await env.AGENTS.getByName(agent.objectName)
      .readEntries({
        after: Math.max(0, record.sourceEntryFrom - 1),
        limit: 1,
        throughEntry: record.sourceEntryTo,
      })
      .catch(() => undefined)
    const entry = page?.entries.find((item) => item.id === record.sourceEntryFrom)
    if (entry === undefined || entry.text.trim().length === 0) return unavailable
    const currentState = await stub.workspaceState().catch(() => undefined)
    if (
      currentState === undefined ||
      currentState.status !== 'active' ||
      !currentState.memberIds.includes(record.sourceAgentId) ||
      (currentState.memberGenerations[record.sourceAgentId] ?? 1) !==
        (state.memberGenerations[record.sourceAgentId] ?? 1)
    ) {
      return unavailable
    }
    return {
      available: true,
      quote: entry.text.trim().slice(0, 200),
      conversationName: `${agent.displayName} とのDM`,
    }
  }
  if ((record.sourceKind ?? 'agent') !== 'workspace') return unavailable
  const sourceStub = workspaceStub(env, record.sourceAgentId)
  const scopeValue = parseScope(record.scope)
  const ownerId = scopeValue.startsWith('agent:') ? scopeValue.slice('agent:'.length) : undefined
  const sourceInitial = await sourceStub.workspaceState().catch(() => undefined)
  if (
    sourceInitial === undefined ||
    sourceInitial.status !== 'active' ||
    (ownerId !== undefined && !sourceInitial.memberIds.includes(ownerId))
  ) {
    return unavailable
  }
  const meta = parseSourceMeta(record.sourceMeta)
  const quote = await sourceStub
    .workspaceMemorySourceQuote({
      scope: record.scope,
      from: record.sourceEntryFrom,
      to: record.sourceEntryTo,
      ...(meta.messageId === undefined ? {} : { messageId: meta.messageId }),
    })
    .catch(() => undefined)
  if (quote === undefined) return unavailable
  const sharedSpace = scopeValue.startsWith('shared:')
    ? scopeValue.slice('shared:'.length)
    : undefined
  const [sourceCurrent, viewCurrent, sourceExtraction, viewExtraction] = await Promise.all([
    sourceStub.workspaceState().catch(() => undefined),
    stub.workspaceState().catch(() => undefined),
    sharedSpace === undefined
      ? Promise.resolve(undefined)
      : sourceStub.workspaceExtractionContext().catch(() => undefined),
    sharedSpace === undefined
      ? Promise.resolve(undefined)
      : stub.workspaceExtractionContext().catch(() => undefined),
  ])
  if (
    sourceCurrent === undefined ||
    sourceCurrent.status !== 'active' ||
    viewCurrent === undefined ||
    viewCurrent.status !== 'active' ||
    (ownerId !== undefined &&
      (!sourceCurrent.memberIds.includes(ownerId) ||
        (sourceCurrent.memberGenerations[ownerId] ?? 1) !==
          (sourceInitial.memberGenerations[ownerId] ?? 1) ||
        !viewCurrent.memberIds.includes(ownerId) ||
        (viewCurrent.memberGenerations[ownerId] ?? 1) !==
          (state.memberGenerations[ownerId] ?? 1))) ||
    (sharedSpace !== undefined &&
      (sourceExtraction === undefined ||
        viewExtraction === undefined ||
        !sourceExtraction.sharedSpaces.includes(sharedSpace) ||
        !viewExtraction.sharedSpaces.includes(sharedSpace)))
  ) {
    return unavailable
  }
  return {
    available: true,
    quote: quote.quote,
    conversationName: quote.conversationName,
    seq: quote.seq,
    messageId: quote.messageId,
  }
}
