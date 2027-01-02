import type { AgentEnv } from '../../../env.ts'
import { workspaceObjectName } from '../../../protocol/object-names.ts'
import { parseEnum } from '../../../shared/reylo.ts'
import type {
  WorkspaceMemoryPage,
  WorkspaceMemoryQuery,
  WorkspaceMemoryView,
} from '../../../protocol.ts'
import {
  RECORD_KINDS,
  RECORD_ORIGINS,
  memoryDb,
  parseMemoryRecord,
  parseScope,
} from '../store/db.ts'
import type { MemoryRecord, Scope } from '../store/db.ts'
import { queries } from '../store/queries/index.ts'

export function workspaceStub(env: Pick<AgentEnv, 'AGENTS'>, workspaceId: string) {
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
    records.map((record) => workspaceMemoryViewOf(env, record, state.memberIds, state.status)),
  )
  return {
    memories,
    sharedScopes: context.sharedSpaces.map((space) => `shared:${space}`),
    ...(rows.length > (query.limit ?? 50) ? { nextBefore: memories.at(-1)?.memoryId } : {}),
  }
}

export function ownsDirectSource(record: MemoryRecord, memberIds: readonly string[]): boolean {
  return (
    record.scope === `agent:${record.sourceAgentId}` && memberIds.includes(record.sourceAgentId)
  )
}

export async function workspaceMemoryViewOf(
  env: Pick<AgentEnv, 'AGENTS'>,
  record: MemoryRecord,
  memberIds: readonly string[],
  workspaceStatus: string,
): Promise<WorkspaceMemoryView> {
  const scope = parseScope(record.scope)
  const scopeKind = scope.startsWith('workspace:')
    ? 'workspace'
    : scope.startsWith('agent:')
      ? 'agent'
      : 'shared'
  const sourceKind = record.sourceKind ?? 'agent'
  const meta = parseSourceMeta(record.sourceMeta)
  const entries =
    record.sourceEntryFrom === null || record.sourceEntryTo === null
      ? undefined
      : { from: record.sourceEntryFrom, to: record.sourceEntryTo }
  let available = false
  if (workspaceStatus === 'active' && entries !== undefined) {
    if (sourceKind === 'agent') available = ownsDirectSource(record, memberIds)
    if (
      sourceKind === 'workspace' &&
      (scopeKind !== 'workspace' || scope === `workspace:${record.sourceAgentId}`)
    ) {
      const evidence = await workspaceStub(env, record.sourceAgentId)
        .workspaceEvidenceMeta(entries)
        .catch(() => undefined)
      available =
        evidence !== undefined &&
        (meta.messageId === undefined || evidence.messageId === meta.messageId)
    }
  }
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
      entries,
      actorKind: meta.actorKind,
      actorAgentId: meta.actorAgentId,
      mentions: meta.mentions,
      everyone: meta.everyone,
      replyToMessageId: meta.replyToMessageId,
      available,
    },
  }
}

export function parseSourceMeta(value: string | null | undefined): {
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
