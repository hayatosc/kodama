export type MemoryScope = `agent:${string}` | `shared:${string}` | `workspace:${string}`

const MEMORY_SCOPE_PATTERN = /^(?:agent|shared|workspace):[a-zA-Z0-9_-]{1,64}$/

export function isMemoryScope(value: unknown): value is MemoryScope {
  return typeof value === 'string' && MEMORY_SCOPE_PATTERN.test(value)
}

export type MemoryKind = 'fact' | 'instruction' | 'event' | 'task'

export interface MemoryView {
  memoryId: string
  kind: MemoryKind
  content: string
  origin: 'remember' | 'extraction' | 'consolidation' | 'shared'
  sourceAgentId: string
  pinned: boolean
  importance: number
  observedAt: number
  createdAt: number
}

export interface MemoryQuery {
  kind?: MemoryKind
  before?: string
  limit?: number
}

export interface MemoryReport {
  day: string
  added: number
  updated: number
  invalidated: number
  reprioritized: number
  skills: number
  tasks: number
}

export interface MemoryPage {
  memories: MemoryView[]
  nextBefore?: string
}

export type WorkspaceMemoryScopeKind = 'workspace' | 'agent' | 'shared'

export interface WorkspaceMemorySourceView {
  kind: 'agent' | 'workspace' | 'memory'
  id: string
  entries?: { from: number; to: number }
  actorKind?: 'operator' | 'agent'
  actorAgentId?: string | null
  mentions?: string[]
  everyone?: boolean
  replyToMessageId?: string | null
  available: boolean
}

export interface WorkspaceMemoryView {
  memoryId: string
  scope: string
  scopeKind: WorkspaceMemoryScopeKind
  kind: MemoryKind
  content: string
  origin: MemoryView['origin']
  importance: number
  pinned: boolean
  required: boolean
  overrides: boolean
  observedAt: number
  createdAt: number
  revision: number
  source: WorkspaceMemorySourceView
}

export interface WorkspaceMemoryQuery {
  kind?: MemoryKind
  before?: string
  limit?: number
}

export interface WorkspaceMemoryPage {
  memories: WorkspaceMemoryView[]
  nextBefore?: string
  sharedScopes?: string[]
}

export interface WorkspaceMemoryMutation {
  requestId: string
  action: 'correct' | 'delete' | 'move'
  memoryId: string
  revision: number
  content?: string
  kind?: MemoryKind
  importance?: number
  scope?: string
}

export interface WorkspaceMemoryMutationResult {
  status: 'applied' | 'conflict' | 'stale' | 'declined'
  memoryId?: string
  reason?: string
}

export interface WorkspaceMemorySourceOpen {
  memoryId: string
}

export interface WorkspaceMemorySourceOpenResult {
  available: boolean
  quote?: string
  conversationName?: string
  seq?: number
  messageId?: string
}
