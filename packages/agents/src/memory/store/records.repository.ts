import { errorText } from '../../lib/errors.ts'
import { parseEnum, prepareQuery } from '../../lib/reylo.ts'
import { SEARCH_VERSION } from '../../lib/search-text.ts'
import { RECORD_KINDS, RECORD_ORIGINS, agentScope, parseMemoryRecord, parseScope } from './db.ts'
import type { MemoryDb, MemoryRecord, RecordKind, Scope } from './db.ts'
import { queries } from './queries/index.ts'
import { termStatements } from './statements.repository.ts'

export async function findMemoryRecordById(
  db: MemoryDb,
  id: string,
): Promise<MemoryRecord | undefined> {
  const row = await queries.getMemoryRecordById.run(db, { id })
  return row === null ? undefined : parseMemoryRecord(row)
}

export async function memoryRevisions(
  db: MemoryDb,
  scopes: readonly Scope[],
): Promise<Record<string, number>> {
  if (scopes.length === 0) return {}
  const rows = await queries.listScopeRevisions.run(db, { scopesJson: JSON.stringify(scopes) })
  return Object.fromEntries(rows.map((row) => [row.scope, row.revision]))
}

export function pageMemories(
  db: MemoryDb,
  scopes: readonly Scope[],
  sourceKind: 'agent' | 'workspace' | 'memory',
  sourceId: string,
  readable: readonly Scope[],
  afterEntry: number,
  throughEntry: number,
  limit: number,
) {
  return queries.listPageMemories.run(db, {
    scopesJson: JSON.stringify(scopes),
    sourceKind,
    sourceId,
    readableJson: JSON.stringify(readable),
    afterEntry,
    throughEntry,
    limit,
  })
}

export function pageCorrections(
  db: MemoryDb,
  scopes: readonly Scope[],
  workspaceId: string,
  afterEntry: number,
  throughEntry: number,
  limit: number,
) {
  return queries.listPageCorrections.run(db, {
    scopesJson: JSON.stringify(scopes),
    sourceId: workspaceId,
    afterEntry,
    throughEntry,
    limit,
  })
}

export async function promptRecords(
  db: MemoryDb,
  agentId: string,
  scopes: readonly Scope[],
  readable: readonly Scope[],
  limit: number,
  kinds: readonly RecordKind[] = ['fact', 'instruction'],
): Promise<MemoryRecord[]> {
  if (scopes.length === 0 || kinds.length === 0 || limit <= 0) return []
  const rows = await queries.listPromptRecords.run(db, {
    own: agentScope(agentId),
    scopesJson: JSON.stringify(scopes),
    readableJson: JSON.stringify(readable),
    kindsJson: JSON.stringify(kinds),
    limit,
  })
  return rows.map(parseMemoryRecord)
}

export async function activeRecordsById(
  db: MemoryDb,
  ids: readonly string[],
): Promise<MemoryRecord[]> {
  if (ids.length === 0) return []
  const rows = await queries.listActiveRecordsById.run(db, { idsJson: JSON.stringify(ids) })
  return rows.map(parseMemoryRecord)
}

export function sharedSourceFence(
  db: MemoryDb,
  sources: readonly Pick<MemoryRecord, 'id' | 'scope' | 'required'>[],
) {
  return prepareQuery(db, queries.insertSharedSourceFence, {
    sourcesJson: JSON.stringify(
      sources.map(({ id, scope, required }) => ({ id, scope, required })),
    ),
  })
}

export function sharedSourceChanged(error: unknown): boolean {
  return errorText(error).includes('CHECK constraint failed: shared_source_changed')
}

export async function listActiveRecordContents(db: MemoryDb, scope: Scope): Promise<string[]> {
  const rows = await queries.listActiveRecordContents.run(db, { scope })
  return rows.map((row) => row.content)
}

export async function activeRecordRevision(
  db: MemoryDb,
  id: string,
): Promise<{ scope: Scope; revision: number } | undefined> {
  const row = await queries.getActiveRecordRevision.run(db, { id })
  return row === null ? undefined : { scope: parseScope(row.scope), revision: row.revision }
}

export function insertMemoryRecordStatement(
  db: MemoryDb,
  params: {
    id: string
    scope: Scope
    kind: string
    content: string
    searchVersion: number
    origin: string
    sourceKind?: string
    sourceAgentId: string
    sourceMetaJson?: string | null
    sourceEntryFrom: number | null
    sourceEntryTo: number | null
    runId: string
    importance: number
    pinned?: boolean
    required: boolean
    overrides: string | null
    observedAt: number
    createdAt: number
    updatedAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertMemoryRecord, {
    ...params,
    sourceKind: params.sourceKind ?? 'agent',
    sourceMetaJson: params.sourceMetaJson ?? null,
    pinned: params.pinned ?? false,
  })
}

export function updateMemoryRecordContentStatements(
  db: MemoryDb,
  params: {
    id: string
    revision: number
    content: string
    nextRevision: number
    updatedAt: number
  },
): D1PreparedStatement[] {
  return [
    prepareQuery(db, queries.updateMemoryRecordContent, {
      ...params,
      searchVersion: SEARCH_VERSION,
    }),
    prepareQuery(db, queries.deleteMemoryTermsByRecord, { recordId: params.id }),
    ...termStatements(db, params.id, params.content),
  ]
}

export function updateMemoryRecordImportanceStatement(
  db: MemoryDb,
  params: {
    id: string
    revision: number
    importance: number
    nextRevision: number
    updatedAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateMemoryRecordImportance, params)
}

export function updateMemoryRecordOperatorStatement(
  db: MemoryDb,
  params: {
    id: string
    revision: number
    importance: number
    sourceMetaJson: string | null
    observedAt: number
    nextRevision: number
    updatedAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateMemoryRecordOperator, params)
}

export function updateMemoryOverrideTargetStatement(
  db: MemoryDb,
  params: { oldId: string; newId: string; updatedAt: number },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateMemoryOverrideTarget, params)
}

export function supersedeMemoryRecordStatement(
  db: MemoryDb,
  params: {
    id: string
    revision: number
    supersededBy: string
    nextRevision: number
    updatedAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateMemoryRecordSuperseded, params)
}

export function invalidateMemoryRecordStatement(
  db: MemoryDb,
  params: { id: string; revision: number; nextRevision: number; updatedAt: number },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateMemoryRecordInvalid, params)
}

export async function listMemories(
  db: MemoryDb,
  scopes: readonly Scope[],
  page: { kind?: RecordKind; before?: string; limit: number },
) {
  if (page.before !== undefined) {
    const cursor = await findMemoryRecordById(db, page.before)
    if (cursor === undefined || !scopes.includes(cursor.scope))
      throw new TypeError(`Unknown memory cursor: ${page.before}`)
  }
  const rows = await queries.listMemories.run(db, {
    scopesJson: JSON.stringify(scopes),
    kind: page.kind ?? null,
    before: page.before ?? null,
    limit: page.limit + 1,
  })
  const memories = rows.slice(0, page.limit).map((row) => ({
    memoryId: row.id,
    kind: parseEnum(RECORD_KINDS, row.kind, 'record kind'),
    content: row.content,
    origin: parseEnum(RECORD_ORIGINS, row.origin, 'record origin'),
    sourceAgentId: row.sourceAgentId,
    pinned: Boolean(row.pinned),
    importance: row.importance,
    observedAt: row.observedAt,
    createdAt: row.createdAt,
  }))
  return {
    memories,
    nextBefore: rows.length > page.limit ? memories.at(-1)?.memoryId : undefined,
  }
}

export async function listScopeMemories(
  db: MemoryDb,
  scope: Scope,
  page: { kind?: RecordKind; before?: string; limit: number },
) {
  return listMemories(db, [scope], page)
}

export async function recordScopesByRun(db: MemoryDb, runId: string): Promise<string[]> {
  const rows = await queries.listMemoryRecordScopesByRun.run(db, { runId })
  return rows.map((row) => row.scope)
}

export function insertWorkspaceMemoryRequestStatement(
  db: MemoryDb,
  params: {
    workspaceId: string
    requestId: string
    payloadHash: string
    resultJson: string
    createdAt: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertWorkspaceMemoryRequest, params)
}

export async function findWorkspaceMemoryRequest(
  db: MemoryDb,
  workspaceId: string,
  requestId: string,
): Promise<{ payloadHash: string; resultJson: string } | undefined> {
  const row = await queries.getWorkspaceMemoryRequest.run(db, { workspaceId, requestId })
  return row === null ? undefined : { payloadHash: row.payloadHash, resultJson: row.resultJson }
}

export async function findActiveDuplicateMemoryRecord(
  db: MemoryDb,
  record: {
    scope: string
    kind: string
    content: string
    sourceKind: string
    sourceAgentId: string
    sourceEntryFrom: number | null
    sourceEntryTo: number | null
  },
): Promise<string | undefined> {
  const row = await queries.findActiveDuplicateMemoryRecord.run(db, record)
  return row?.id
}
