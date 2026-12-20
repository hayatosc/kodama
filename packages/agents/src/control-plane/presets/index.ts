import type { AgentPresetSummary } from '../../protocol.ts'
import { agentArchitectPreset } from './agent-architect.ts'
import type { AgentPreset } from './types.ts'

export type { AgentPreset, AgentPresetSchedule, AgentPresetSkill } from './types.ts'

export const AGENT_PRESETS: readonly AgentPreset[] = [agentArchitectPreset]

const presetsById = new Map<string, AgentPreset>(AGENT_PRESETS.map((preset) => [preset.id, preset]))

export function findAgentPreset(id: string): AgentPreset | undefined {
  return presetsById.get(id)
}

export function listAgentPresets(): AgentPresetSummary[] {
  return AGENT_PRESETS.map((preset) => ({
    id: preset.id,
    version: preset.version,
    displayName: preset.displayName,
    defaultSlug: preset.defaultSlug,
    tagline: preset.tagline,
    summary: preset.summary,
    highlights: preset.highlights,
    scheduleSummaries: preset.schedules.map((item) => item.summary),
  }))
}
