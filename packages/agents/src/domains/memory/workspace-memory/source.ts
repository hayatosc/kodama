import type { AgentEnv } from '../../../env.ts'
import type { WorkspaceMemorySourceOpenResult } from '../../../protocol.ts'
import { managementDb } from '../../registry/db.ts'
import { findAgentById } from '../../registry/registry-db.ts'
import { memoryDb, parseScope } from '../store/db.ts'
import { findMemoryRecordById } from '../store/records-db.ts'
import { ownsDirectSource, parseSourceMeta, workspaceMemoryScopes, workspaceStub } from './read.ts'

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
    if (!ownsDirectSource(record, context.memberIds)) return unavailable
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
