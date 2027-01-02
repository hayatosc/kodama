import type { ModelThinkingLevel } from '@earendil-works/pi-ai'
import type { AvatarChoice } from './avatar.ts'

export const MCP_TOOL_LIMIT = 256

export const AGENT_KINDS = ['working', 'dedicated'] as const
export const AGENT_STATUSES = [
  'provisioning',
  'active',
  'pausing',
  'paused',
  'archived',
  'deleting',
  'deleted',
] as const

export interface McpToolSelection {
  serverId: string
  serverRevision: number
  toolId: string
  modelName: string
  digest: string
  credentialId: string
  readOnly?: boolean
}

export interface AgentConfig {
  model: { provider: string; modelId: string }
  systemPrompt: string
  thinkingLevel: ModelThinkingLevel
  webSearchRoute?: 'auto' | 'keyless'
  tools: string[]
  mcp?: McpToolSelection[]
  sharedSpaces: string[]
}

export interface MemoryPolicy {
  extract: boolean
  remember: boolean
}

export interface AgentPresetRef {
  id: string
  version: number
}

export interface AgentSettings extends AgentConfig {
  schemaVersion: 1
  description?: string
  labels?: string[]
  disabledMcpServerIds?: string[]
  memoryPolicy: MemoryPolicy
  toolPolicy?: Record<string, 'allow' | 'ask' | 'auto' | 'deny'>
  preset?: AgentPresetRef
}

export type AgentStatus = (typeof AGENT_STATUSES)[number]

export interface AgentSummary {
  agentId: string
  kind: (typeof AGENT_KINDS)[number]
  displayName: string
  slug?: string
  avatar?: AvatarChoice
  status: AgentStatus
  desiredVersion: number
  appliedVersion: number
  pending: boolean
  purgeAfter?: number
  createdAt: number
  updatedAt: number
  main?: boolean
  mainGeneration?: number
}

export interface MainAgentState {
  agentId?: string
  generation: number
  updatedAt?: number
}

export interface SetMainAgentRequest {
  agentId: string
  expectedAgentId?: string
  expectedGeneration: number
}

export interface CreateAgentRequest {
  requestId: string
  displayName: string
  slug?: string
  avatar?: AvatarChoice
  settings?: AgentSettings
}
