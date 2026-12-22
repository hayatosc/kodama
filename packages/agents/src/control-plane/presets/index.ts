import type { AgentPresetSummary } from '../../protocol.ts'
import { agentArchitectPreset } from './agent-architect.ts'
import { memoryAgentPreset } from './memory-agent.ts'
import type { AgentPreset } from './types.ts'

export { agentArchitectPreset } from './agent-architect.ts'
export { memoryAgentPreset } from './memory-agent.ts'
export type { AgentPreset, AgentPresetSchedule, AgentPresetSkill } from './types.ts'

export const AGENT_PRESETS: readonly AgentPreset[] = [agentArchitectPreset, memoryAgentPreset]

const scheduleTitles = new Map(
  AGENT_PRESETS.flatMap((preset) =>
    preset.schedules.map((item) => [item.instruction, item.title] as const),
  ),
)

export function presetScheduleTitle(instruction: string): string | undefined {
  return scheduleTitles.get(instruction)
}

const presetsById = new Map<string, AgentPreset>(AGENT_PRESETS.map((preset) => [preset.id, preset]))

export function findAgentPreset(id: string): AgentPreset | undefined {
  return presetsById.get(id)
}

export function listAgentPresets(): AgentPresetSummary[] {
  return AGENT_PRESETS.map((preset) => ({
    id: preset.id,
    version: preset.version,
    kind: preset.kind,
    displayName: preset.displayName,
    ...(preset.avatar === undefined ? {} : { avatar: preset.avatar }),
    tagline: preset.tagline,
    summary: preset.summary,
    highlights: preset.highlights,
    scheduleSummaries: preset.schedules.map((item) => item.summary),
  }))
}
