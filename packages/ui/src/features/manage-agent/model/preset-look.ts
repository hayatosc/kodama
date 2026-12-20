import {
  agentColor,
  type AgentColor,
  type AgentPose,
  type AgentProp,
} from '#entities/agent/index.js'

export type PresetLook = {
  color: AgentColor
  idlePose: AgentPose
  hoverPose: AgentPose
  prop?: AgentProp
}

const PRESET_LOOKS: Readonly<Record<string, PresetLook>> = {
  'agent-architect': {
    color: 'yellow',
    idlePose: 'work',
    hoverPose: 'happy',
    prop: 'lens',
  },
  'memory-agent': {
    color: 'system',
    idlePose: 'write',
    hoverPose: 'happy',
    prop: 'pen',
  },
}

export function presetLook(presetId: string): PresetLook {
  return (
    PRESET_LOOKS[presetId] ?? {
      color: agentColor(presetId, { kind: 'working' }),
      idlePose: 'idle',
      hoverPose: 'happy',
    }
  )
}
