import type { AvatarChoice } from './avatar.ts'
import type { AgentSummary } from './agents.ts'
import type { ConfigWriteResult } from './config.ts'

export interface AgentPresetSummary {
  id: string
  version: number
  kind: 'working' | 'dedicated'
  displayName: string
  defaultSlug?: string
  avatar?: AvatarChoice
  tagline: string
  summary: string
  highlights: readonly string[]
  scheduleSummaries: readonly string[]
}

export interface CreateAgentFromPresetRequest {
  requestId: string
  presetId: string
  displayName?: string
  slug?: string
  timezone?: string
}

export interface ApplyAgentPresetRequest {
  requestId: string
  presetId: string
  timezone?: string
}

export interface ApplyAgentPresetResult {
  agent: AgentSummary
  config: ConfigWriteResult
  skillsWritten: number
  schedulesSeeded: number
}
