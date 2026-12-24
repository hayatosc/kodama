import { sha256Hex } from '../lib/hash.ts'
import type { AgentEnv } from '../env.ts'
import { managementDb } from '../control-plane/db.ts'
import { findWorkspaceById } from '../control-plane/workspace.repository.ts'
import { workspaceObjectName } from '../lib/workspace-object-name.ts'
import { currentSettingsByAgentIds } from '../control-plane/registry.repository.ts'
import { parseStoredSettings } from '../control-plane/config.ts'
import { parseEnum } from '../lib/reylo.ts'
import {
  RECORD_KINDS,
  RECORD_ORIGINS,
  memoryDb,
  parseMemoryRecord,
  parseScope,
} from './store/db.ts'
import type { MemoryRecord, RecordKind, Scope } from './store/db.ts'
import { queries } from './store/queries/index.ts'
import { applyOperation } from './store/records.service.ts'
import { findMemoryRecordById } from './store/records.repository.ts'
import type { OperationContext } from './store/statements.repository.ts'
import type { NewRecord } from './store/records.service.ts'
import type {
  WorkspaceMemoryMutation,
  WorkspaceMemoryMutationResult,
  WorkspaceMemoryPage,
  WorkspaceMemoryQuery,
  WorkspaceMemoryView,
} from '../protocol.ts'

export async function workspaceMemoryScopes(
  env: AgentEnv,
  workspaceId: string,
): Promise<{ workspaceId: string; memberIds: string[]; scopes: Scope[]; sharedSpaces: string[] }> {
  const workspace = await findWorkspaceById(managementDb(env.MANAGEMENT_DB), workspaceId)
  if (workspace === undefined) throw new TypeError(`Unknown workspace: ${workspaceId}`)
  const settings = await currentSettingsByAgentIds(
    managementDb(env.MANAGEMENT_DB),
    workspace.memberIds,
  )
  const shared = new Set<string>()
  for (const json of settings.values()) {
    try {
      for (const space of parseStoredSettings(JSON.parse(json)).sharedSpaces) shared.add(space)
    } catch {
      continue
    }
  }
  const scopes: Scope[] = [
    parseScope(`workspace:${workspaceId}`),
    ...workspace.memberIds.map((id) => parseScope(`agent:${id}`)),
    ...[...shared].map((space) => parseScope(`shared:${space}`)),
  ]
  return { workspaceId, memberIds: workspace.memberIds, scopes, sharedSpaces: [...shared] }
}

export async function listWorkspaceMemoryViews(
  env: AgentEnv,
  workspaceId: string,
  query: WorkspaceMemoryQuery,
): Promise<WorkspaceMemoryPage> {
  const workspace = await findWorkspaceById(managementDb(env.MANAGEMENT_DB), workspaceId)
  if (workspace === undefined) throw new TypeError(`Unknown workspace: ${workspaceId}`)
  const context = await workspaceMemoryScopes(env, workspaceId)
  const rows = await queries.listWorkspaceMemoryRecords.run(memoryDb(env.MEMORY_DB), {
    scopesJson: JSON.stringify(context.scopes),
    kind: query.kind ?? '',
    before: query.before ?? '',
    limit: (query.limit ?? 50) + 1,
  })
  const records = rows.slice(0, query.limit ?? 50).map(parseMemoryRecord)
  const memories = records.map((record) =>
    workspaceMemoryViewOf(record, workspace.memberIds, workspace.status),
  )
  return {
    memories,
    ...(rows.length > (query.limit ?? 50) ? { nextBefore: memories.at(-1)?.memoryId } : {}),
  }
}

function workspaceMemoryViewOf(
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
    scopeKind !== 'workspace' || workspaceStatus === 'active'
      ? sourceKind === 'agent'
        ? memberIds.includes(record.sourceAgentId)
        : true
      : true
  return {
    memoryId: record.id,
    scope,
    scopeKind,
    kind: parseEnum(RECORD_KINDS, record.kind, 'record kind'),
    content: record.content,
    origin: parseEnum(RECORD_ORIGINS, record.origin, 'record origin'),
    importance: record.importance,
    pinned: Boolean(record.pinned),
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
    }
  } catch {
    return {}
  }
}

function contextFor(workspaceId: string, requestId: string, now: number): OperationContext {
  return {
    opId: `${workspaceId}:${requestId}`,
    jobId: `operator:${workspaceId}`,
    runId: requestId,
    actor: 'operator',
    now,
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
  const workspace = await findWorkspaceById(managementDb(env.MANAGEMENT_DB), workspaceId)
  if (workspace === undefined) throw new TypeError(`Unknown workspace: ${workspaceId}`)
  if (workspace.status !== 'active') throw new TypeError(`workspace_unavailable: ${workspaceId}`)
  const context = await workspaceMemoryScopes(env, workspaceId)
  const db = memoryDb(env.MEMORY_DB)
  const old = await findMemoryRecordById(db, request.memoryId)
  if (old === undefined || old.status !== 'active') {
    return { status: 'conflict', reason: 'target_changed' }
  }
  if (!context.scopes.includes(parseScope(old.scope))) {
    throw new TypeError('workspace_memory_denied: record is outside this workspace')
  }
  if (old.revision !== request.revision) return { status: 'conflict', reason: 'target_changed' }
  const now = Date.now()
  const opContext = contextFor(workspaceId, request.requestId, now)
  if (request.action === 'delete') {
    const result = await applyOperation(db, opContext, {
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
    if (result.status === 'applied') await notifyMemoryChanged(env, workspaceId, [old.scope])
    return mutationResult(result, old.id)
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
      observedAt: now,
    }
    const result = await applyOperation(db, opContext, {
      type: 'supersede',
      oldId: old.id,
      oldRevision: old.revision,
      record,
    })
    if (result.status === 'applied') await notifyMemoryChanged(env, workspaceId, [old.scope])
    return mutationResult(result, result.status === 'applied' ? result.recordId : old.id)
  }
  const target = parseScope(request.scope ?? old.scope)
  if (!context.scopes.includes(target)) {
    throw new TypeError('workspace_memory_denied: target scope is outside this workspace')
  }
  if (target === old.scope) return { status: 'conflict', reason: 'target_changed' }
  const record: NewRecord = {
    scope: target,
    kind: request.kind ?? old.kind,
    content: (request.content ?? old.content).trim(),
    origin: old.origin,
    sourceKind: old.sourceKind ?? 'agent',
    sourceAgentId: old.sourceAgentId,
    sourceMeta: operatorMeta(workspaceId, old, { action: 'move', fromScope: old.scope }),
    importance: request.importance ?? old.importance,
    ...(old.sourceEntryFrom === null || old.sourceEntryTo === null
      ? {}
      : { sourceEntries: { from: old.sourceEntryFrom, to: old.sourceEntryTo } }),
    observedAt: now,
  }
  const moved = await applyOperation(db, opContext, {
    type: 'move',
    oldId: old.id,
    oldRevision: old.revision,
    record,
    reason: `moved to ${target}`,
  })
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
