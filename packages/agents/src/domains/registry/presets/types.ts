import type { ModelThinkingLevel } from '@earendil-works/pi-ai'
import type { AgentPermissions, AvatarChoice, SessionMode } from '../../../protocol.ts'

export interface AgentPresetSchedule {
  key: string
  summary: string
  schedule: { kind: 'interval'; every_seconds: number } | { kind: 'cron'; expression: string }
  instruction: string
  sessionMode?: SessionMode
}

export interface AgentPresetSkill {
  name: string
  description: string
  body: string
}

export interface AgentPreset {
  id: string
  version: number
  kind: 'working' | 'dedicated'
  displayName: string
  defaultSlug?: string
  avatar?: AvatarChoice
  tagline: string
  summary: string
  highlights: readonly string[]
  description: string
  labels: readonly string[]
  permissions?: AgentPermissions
  extraTools?: readonly string[]
  toolPolicyOverrides?: Readonly<Record<string, 'allow' | 'ask' | 'auto' | 'deny'>>
  thinkingLevel?: ModelThinkingLevel
  systemPrompt: string
  skills: readonly AgentPresetSkill[]
  schedules: readonly AgentPresetSchedule[]
}
