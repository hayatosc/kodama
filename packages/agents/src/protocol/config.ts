import type { AgentSettings } from './agents.ts'

export interface RenameAgentRequest {
  displayName?: string
  slug?: string | null
}

export interface UpdateConfigRequest {
  requestId: string
  settings: AgentSettings
  expectedVersion: number
  comment?: string
}

export interface RollbackConfigRequest {
  requestId: string
  toVersion: number
  expectedVersion: number
  comment?: string
}

export interface ConfigVersion {
  version: number
  settings: AgentSettings
  source: 'operator' | 'system'
  comment?: string
  createdAt: number
}

export interface ApplyResult {
  state: 'applied' | 'pending' | 'stale' | 'failed'
  appliedVersion: number
}

export interface ConfigWriteResult {
  version: number
  apply: ApplyResult
}

export interface SeedResult {
  installId: string
  memoryAgentId: string
}
