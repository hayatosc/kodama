import { parseEnum } from '../../../shared/reylo.ts'

export type Scope = `agent:${string}` | `shared:${string}` | `workspace:${string}`

export const RECORD_KINDS = ['fact', 'event', 'instruction', 'task'] as const
const RECORD_STATUSES = ['active', 'superseded', 'invalid', 'archived'] as const
export const RECORD_ORIGINS = ['remember', 'extraction', 'consolidation', 'shared'] as const
export const RECORD_SOURCE_KINDS = ['agent', 'workspace', 'memory'] as const

export type RecordKind = (typeof RECORD_KINDS)[number]
type RecordStatus = (typeof RECORD_STATUSES)[number]
export type RecordOrigin = (typeof RECORD_ORIGINS)[number]
export type RecordSourceKind = (typeof RECORD_SOURCE_KINDS)[number]

export type MemoryDb = D1Database

export interface MemoryRecord {
  id: string
  scope: Scope
  kind: RecordKind
  content: string
  searchVersion: number
  status: RecordStatus
  supersededBy: string | null
  origin: RecordOrigin
  sourceKind?: RecordSourceKind
  sourceAgentId: string
  sourceMeta?: string | null
  sourceEntryFrom: number | null
  sourceEntryTo: number | null
  runId: string
  importance: number
  pinned: boolean
  overrides: string | null
  required: boolean
  useCount: number
  lastUsedAt: number | null
  observedAt: number
  createdAt: number
  updatedAt: number
  revision: number
}

const SCOPE_PATTERN = /^(?:agent|shared|workspace):[a-zA-Z0-9_-]{1,64}$/

export function isScope(value: unknown): value is Scope {
  return typeof value === 'string' && SCOPE_PATTERN.test(value)
}

export function parseScope(value: string): Scope {
  if (!isScope(value)) throw new TypeError(`Unexpected memory scope: ${value}`)
  return value
}

export function parseMemoryRecord(row: {
  id: string
  scope: string
  kind: string
  content: string
  searchVersion: number
  status: string
  supersededBy: string | null
  origin: string
  sourceKind?: string
  sourceAgentId: string
  sourceMetaJson?: string | null
  sourceEntryFrom: number | null
  sourceEntryTo: number | null
  runId: string
  importance: number
  pinned: boolean
  overrides: string | null
  required: boolean
  useCount: number
  lastUsedAt: number | null
  observedAt: number
  createdAt: number
  updatedAt: number
  revision: number
}): MemoryRecord {
  return {
    ...row,
    sourceKind: parseEnum(RECORD_SOURCE_KINDS, row.sourceKind ?? 'agent', 'record source kind'),
    sourceMeta: row.sourceMetaJson ?? null,
    scope: parseScope(row.scope),
    kind: parseEnum(RECORD_KINDS, row.kind, 'record kind'),
    status: parseEnum(RECORD_STATUSES, row.status, 'record status'),
    origin: parseEnum(RECORD_ORIGINS, row.origin, 'record origin'),
  }
}

export function memoryDb(d1: D1Database): MemoryDb {
  return d1
}

export function agentScope(agentId: string): Scope {
  return `agent:${agentId}`
}

export function workspaceScope(workspaceId: string): Scope {
  return `workspace:${workspaceId}`
}

export function readableScopes(
  agentId: string,
  sharedSpaces: readonly string[],
  workspaceId?: string,
): Scope[] {
  const scopes = [agentScope(agentId), ...sharedSpaces.map((space): Scope => `shared:${space}`)]
  if (workspaceId !== undefined) scopes.push(workspaceScope(workspaceId))
  return scopes
}
